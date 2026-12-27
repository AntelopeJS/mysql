import {
  ALL,
  type CharSet,
  CharsOf,
  Complement,
  DIGITS,
  LINE_ENDS,
  SetOf,
  SPACES,
  UpperCased,
  WORD,
} from "./char-set";

/** One character, or as many characters of a set in a row as there are. */
interface Item {
  readonly set: CharSet;
  readonly isRun: boolean;
}

/** One way a text matches a pattern: items in a row, bound to the start or to the end of the text. */
export interface Branch {
  readonly items: readonly Item[];
  readonly fromStart: boolean;
  readonly toEnd: boolean;
}

export interface Pattern {
  readonly branches: readonly Branch[];
  /** Whether the pattern compares characters in upper case. */
  readonly ignoresCase: boolean;
}

/** The most branches a pattern is taken apart into: each is one more test of a row. */
const MAX_BRANCHES = 64;
/** The most characters a branch may name, which a pattern of `LIKE` holds with their brackets. */
const MAX_ITEMS = 400;

const IGNORE_CASE = "(?i)";

/** What a letter stands for after a backslash: a control character, or a class. */
const ESCAPES: ReadonlyMap<string, CharSet> = new Map([
  ["n", CharsOf("\n")],
  ["r", CharsOf("\r")],
  ["t", CharsOf("\t")],
  ["v", CharsOf("\v")],
  ["f", CharsOf("\f")],
  ["d", DIGITS],
  ["D", Complement(DIGITS)],
  ["w", WORD],
  ["W", Complement(WORD)],
  ["s", SPACES],
  ["S", Complement(SPACES)],
]);

const START: unique symbol = Symbol("start");
const END: unique symbol = Symbol("end");

type Part = Item | typeof START | typeof END;
type Sequence = readonly Part[];

function IsItem(part: Part): part is Item {
  return part !== START && part !== END;
}

/** Why a pattern cannot be tested, worded after "the pattern …". */
export class Unmatchable extends Error {}

/** Reads a JavaScript pattern into the ways a text may match it, or refuses what no run of characters tells. */
class Reader {
  #at = 0;

  public constructor(
    private readonly text: string,
    private readonly fold: (set: CharSet) => CharSet,
  ) {}

  public whole(): readonly Sequence[] {
    const read = this.#alternatives();
    if (this.#at < this.text.length) {
      throw new Unmatchable("closes a group it does not open");
    }
    return read;
  }

  #alternatives(): readonly Sequence[] {
    const all = [...this.#sequence()];
    while (this.#takes("|")) {
      all.push(...this.#sequence());
    }
    return Bounded(all);
  }

  #sequence(): readonly Sequence[] {
    let read: readonly Sequence[] = [[]];
    while (this.#at < this.text.length && !"|)".includes(this.text[this.#at])) {
      read = Followed(read, this.#repeated(this.#atom()));
    }
    return read;
  }

  #atom(): readonly Sequence[] {
    const char = this.text[this.#at];
    this.#at += 1;
    switch (char) {
      case "^":
        return [[START]];
      case "$":
        return [[END]];
      case ".":
        return One(Complement(LINE_ENDS));
      case "(":
        return this.#group();
      case "[":
        return One(this.#class());
      case "\\":
        return One(this.fold(this.#escape(false)));
      case "*":
      case "+":
      case "?":
        throw new Unmatchable("repeats nothing");
      default:
        return One(this.fold(CharsOf(char)));
    }
  }

  #group(): readonly Sequence[] {
    if (this.#takes("?") && !this.#takes(":")) {
      throw new Unmatchable("looks around, or names a group");
    }
    const read = this.#alternatives();
    if (!this.#takes(")")) {
      throw new Unmatchable("does not close a group");
    }
    return read;
  }

  #class(): CharSet {
    const isNegated = this.#takes("^");
    const ranges: (readonly [number, number])[] = [];
    while (!this.#takes("]")) {
      if (this.#at >= this.text.length) {
        throw new Unmatchable("does not close a class");
      }
      const low = this.#member();
      if (this.text[this.#at] !== "-" || this.text[this.#at + 1] === "]") {
        ranges.push(...low);
        continue;
      }
      this.#at += 1;
      const high = this.#member();
      if (IsOne(low) && IsOne(high)) {
        if (low[0][0] > high[0][0]) {
          throw new Unmatchable("holds a range out of order");
        }
        ranges.push([low[0][0], high[0][0]]);
      } else {
        ranges.push(...low, ...CharsOf("-"), ...high);
      }
    }
    const set = this.fold(SetOf(...ranges));
    return isNegated ? Complement(set) : set;
  }

  #member(): CharSet {
    if (this.#at >= this.text.length) {
      throw new Unmatchable("does not close a class");
    }
    const char = this.text[this.#at];
    this.#at += 1;
    return char === "\\" ? this.#escape(true) : CharsOf(char);
  }

  #escape(isInClass: boolean): CharSet {
    const char = this.text.charAt(this.#at);
    this.#at += 1;
    const known = ESCAPES.get(char);
    if (known) {
      return known;
    }
    if (char === "b" && isInClass) {
      return CharsOf("\b");
    }
    if (char === "x" || char === "u") {
      return this.#unit(char, char === "x" ? 2 : 4);
    }
    if (char === "" || /[\w]/.test(char)) {
      throw new Unmatchable(`uses \\${char}`);
    }
    return CharsOf(char);
  }

  #unit(name: string, length: number): CharSet {
    const digits = this.text.slice(this.#at, this.#at + length);
    if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(digits)) {
      return CharsOf(name);
    }
    this.#at += length;
    return CharsOf(String.fromCharCode(Number.parseInt(digits, 16)));
  }

  /** The atom before, as often as its counts say. An atom that asks for nothing asks for nothing however often it is repeated. */
  #repeated(read: readonly Sequence[]): readonly Sequence[] {
    const [min, max] = this.#counts();
    const isEmpty = read.every((sequence) => sequence.length === 0);
    if (isEmpty || (min === 1 && max === 1)) {
      return read;
    }
    let least: readonly Sequence[] = [[]];
    for (let count = 0; count < min; count += 1) {
      least = Followed(least, read);
    }
    if (max === Infinity) {
      return Followed(least, Runs(read));
    }
    const all = [...least];
    let more = least;
    for (let count = min; count < max; count += 1) {
      more = Followed(more, read);
      all.push(...more);
      Bounded(all);
    }
    return all;
  }

  /** How often the atom before is repeated. A lazy repetition finds the same texts. */
  #counts(): readonly [number, number] {
    const [text, simple, min, comma, max] =
      /^(?:([*+?])|\{(\d+)(?:(,)(\d+)?)?\})\??/.exec(
        this.text.slice(this.#at),
      ) ?? [];
    if (text === undefined) {
      return [1, 1];
    }
    this.#at += text.length;
    if (simple !== undefined) {
      return [simple === "+" ? 1 : 0, simple === "?" ? 1 : Infinity];
    }
    const least = Number(min);
    const most = max === undefined ? Infinity : Number(max);
    return [least, comma === undefined ? least : most];
  }

  #takes(char: string): boolean {
    const isNext = this.text[this.#at] === char;
    this.#at += isNext ? 1 : 0;
    return isNext;
  }
}

function IsOne(set: CharSet): boolean {
  return set.length === 1 && set[0][0] === set[0][1];
}

function One(set: CharSet): readonly Sequence[] {
  return [[{ set, isRun: false }]];
}

function Bounded(sequences: readonly Sequence[]): readonly Sequence[] {
  if (
    sequences.length > MAX_BRANCHES ||
    sequences.some((sequence) => sequence.length > MAX_ITEMS)
  ) {
    throw new Unmatchable("stands for too many texts");
  }
  return sequences;
}

function Followed(
  first: readonly Sequence[],
  then: readonly Sequence[],
): readonly Sequence[] {
  return Bounded(
    first.flatMap((left) => then.map((right) => [...left, ...right])),
  );
}

/** Any number of repetitions, which are one run where what repeats is one character. */
function Runs(read: readonly Sequence[]): readonly Sequence[] {
  const sets = read.map((sequence) => {
    const [part] = sequence;
    if (sequence.length !== 1 || !IsItem(part)) {
      throw new Unmatchable("repeats more than one character");
    }
    return part.set;
  });
  return [[{ set: SetOf(...sets.flat()), isRun: true }]];
}

/**
 * A sequence bound where its anchors say; nothing where an anchor stands past or before a character,
 * which no text meets. A run at an end that is bound to nothing may be empty, so it asks for nothing.
 */
function BranchOf(sequence: Sequence): Branch | undefined {
  const items = sequence.filter(IsItem);
  const lastStart = sequence.lastIndexOf(START);
  const firstEnd = sequence.indexOf(END);
  const before = sequence.slice(0, Math.max(lastStart, 0)).filter(IsItem);
  const after = firstEnd < 0 ? [] : sequence.slice(firstEnd).filter(IsItem);
  if ([...before, ...after].some(({ isRun }) => !isRun)) {
    return undefined;
  }
  const kept = items.slice(before.length, items.length - after.length);
  const fromStart = lastStart >= 0;
  const toEnd = firstEnd >= 0;
  const first = fromStart ? 0 : kept.findIndex(({ isRun }) => !isRun);
  const last = toEnd
    ? kept.length
    : kept.findLastIndex(({ isRun }) => !isRun) + 1;
  return {
    items: first < 0 ? [] : kept.slice(first, last),
    fromStart,
    toEnd,
  };
}

/** Takes a JavaScript pattern apart, with the `(?i)` the other engines read at its start. */
export function PatternOf(pattern: string): Pattern {
  const ignoresCase = pattern.startsWith(IGNORE_CASE);
  const text = ignoresCase ? pattern.slice(IGNORE_CASE.length) : pattern;
  const reader = new Reader(text, ignoresCase ? UpperCased : (set) => set);
  return {
    branches: reader.whole().flatMap((sequence) => BranchOf(sequence) ?? []),
    ignoresCase,
  };
}

export function IsAny(set: CharSet): boolean {
  return Complement(set).length === 0 && set.length === ALL.length;
}
