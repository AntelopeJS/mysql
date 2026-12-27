/** What an engine spells its own way in a pattern that otherwise reads as every engine does. */
interface PatternFlavour {
  /** One code point as an escape, which the engine reads inside a class and outside one. */
  readonly codePoint: (code: number) => string;
  /** The end of the input alone, which is what JavaScript's `$` matches. */
  readonly endOfInput: string;
}

const ESCAPE = "\\";
const CLASS_OPEN = "[";
const CLASS_CLOSE = "]";

/** The members of JavaScript's `\d` and `\w`. An engine's own hold other scripts' digits and letters. */
const DIGIT = "0-9";
const WORD_MEMBERS = "A-Za-z0-9_";
const WORD = `[${WORD_MEMBERS}]`;

const VERTICAL_TAB = 0x0b;
const BACKSPACE = 0x08;

/** Inclusive code point ranges, lowest first and apart from one another. */
type CodeRanges = readonly (readonly [number, number])[];

const LAST_CODE_POINT = 0x10ffff;

const DIGIT_RANGES: CodeRanges = [[0x30, 0x39]];
const WORD_RANGES: CodeRanges = [
  [0x30, 0x39],
  [0x41, 0x5a],
  [0x5f, 0x5f],
  [0x61, 0x7a],
];
const SPACE_RANGES: CodeRanges = [
  [0x09, 0x0d],
  [0x20, 0x20],
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
  [0xfeff, 0xfeff],
];

/** The code points of the ranges, as class members. */
function Members(ranges: CodeRanges, { codePoint }: PatternFlavour): string {
  return ranges
    .map(([low, high]) =>
      low === high ? codePoint(low) : `${codePoint(low)}-${codePoint(high)}`,
    )
    .join("");
}

/** Every code point outside the ranges, which never hold the first or the last one. */
function Outside(ranges: CodeRanges): CodeRanges {
  const starts = [0, ...ranges.map(([, high]) => high + 1)];
  const ends = [...ranges.map(([low]) => low - 1), LAST_CODE_POINT];
  return starts.map((start, index) => [start, ends[index]] as const);
}

/** What JavaScript reads otherwise than an engine, as the engine reads it the JavaScript way. */
interface Rewrites {
  /** The characters that are syntax outside a class. */
  readonly syntax: ReadonlyMap<string, string>;
  /** The letters after a backslash outside a class, and those inside one, as members of it. */
  readonly escapes: ReadonlyMap<string, string>;
  readonly classEscapes: ReadonlyMap<string, string>;
}

/**
 * The rewrites in an engine's flavour. JavaScript's `.` stops at its four line terminators only, its
 * `\v` is the vertical tab alone, and its `[\b]` a backspace. A word boundary is spelled with
 * lookarounds over its `\w`. A negated class escape inside a class is spelled as ranges, since
 * PCRE2 has no nested set.
 */
function RewritesOf(flavour: PatternFlavour): Rewrites {
  const { codePoint, endOfInput } = flavour;
  const space = Members(SPACE_RANGES, flavour);
  const verticalTab = codePoint(VERTICAL_TAB);
  return {
    syntax: new Map([
      [".", `[^\\n\\r${codePoint(0x2028)}${codePoint(0x2029)}]`],
      ["$", endOfInput],
    ]),
    escapes: new Map([
      ["d", `[${DIGIT}]`],
      ["D", `[^${DIGIT}]`],
      ["w", WORD],
      ["W", `[^${WORD_MEMBERS}]`],
      ["s", `[${space}]`],
      ["S", `[^${space}]`],
      ["b", `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`],
      ["B", `(?:(?<=${WORD})(?=${WORD})|(?<!${WORD})(?!${WORD}))`],
      ["v", verticalTab],
    ]),
    classEscapes: new Map([
      ["d", DIGIT],
      ["D", Members(Outside(DIGIT_RANGES), flavour)],
      ["w", WORD_MEMBERS],
      ["W", Members(Outside(WORD_RANGES), flavour)],
      ["s", space],
      ["S", Members(Outside(SPACE_RANGES), flavour)],
      ["b", codePoint(BACKSPACE)],
      ["v", verticalTab],
    ]),
  };
}

/**
 * The escapes that stand for a set of characters. JavaScript never reads one as an end of a range:
 * `\d-a` inside a class is three members, the hyphen and `a` included.
 */
const SET_ESCAPES = new Set(["d", "D", "w", "W", "s", "S"]);

/**
 * The characters an engine reads otherwise than JavaScript inside a class, each escaped where it
 * stands for itself: ICU's nested set, intersection and hyphen, which it reads doubled as a set
 * difference, and the dot, equals sign and colon, which open a POSIX element in PCRE2 and PostgreSQL.
 */
const CLASS_SYNTAX = new Set(["[", "&", "-", ".", "=", ":"]);

const HYPHEN = "-";
const NEGATION = "^";

/** The escapes of one character that run past the character after the backslash, by their length. */
const LONG_ESCAPES = [
  { letter: "x", pattern: /^[0-9A-Fa-f]{2}/u, length: 2 },
  { letter: "u", pattern: /^[0-9A-Fa-f]{4}/u, length: 4 },
  { letter: "c", pattern: /^[A-Za-z]/u, length: 1 },
];

/** How many characters the escape at `at` spans, the backslash included. */
function EscapeLength(pattern: string, at: number): number {
  const letter = pattern[at + 1];
  const rest = pattern.slice(at + 2);
  const long = LONG_ESCAPES.find(
    (escape) => escape.letter === letter && escape.pattern.test(rest),
  );
  return 2 + (long?.length ?? 0);
}

/**
 * One member of a class as JavaScript reads it, spelled for the engine. A set escape stands for many
 * characters, so it never ends a range; an unescaped hyphen is the one member that can join the two
 * beside it into one.
 */
interface ClassAtom {
  readonly spelled: string;
  readonly isSet: boolean;
  readonly isRangeHyphen: boolean;
}

function ClassAtoms(body: string, { classEscapes }: Rewrites): ClassAtom[] {
  const atoms: ClassAtom[] = [];
  for (let at = 0; at < body.length; at++) {
    const char = body[at];
    if (char === ESCAPE && at + 1 < body.length) {
      const length = EscapeLength(body, at);
      const escaped = body[at + 1];
      atoms.push({
        spelled: classEscapes.get(escaped) ?? body.slice(at, at + length),
        isSet: SET_ESCAPES.has(escaped),
        isRangeHyphen: false,
      });
      at += length - 1;
      continue;
    }
    atoms.push({
      spelled: CLASS_SYNTAX.has(char) ? ESCAPE + char : char,
      isSet: false,
      isRangeHyphen: char === HYPHEN,
    });
  }
  return atoms;
}

/**
 * A class body as the engine reads it the JavaScript way. JavaScript reads the members left to right,
 * and a member, a hyphen and a member are one range, or three members where either end is a set
 * escape. Every other hyphen stands for itself, and so does every member after a range.
 */
function TranslateClass(body: string, rewrites: Rewrites): string {
  const negated = body.startsWith(NEGATION);
  const atoms = ClassAtoms(negated ? body.slice(1) : body, rewrites);
  let out = negated ? NEGATION : "";
  for (let at = 0; at < atoms.length; at++) {
    const low = atoms[at];
    const hyphen = atoms.at(at + 1);
    const high = atoms.at(at + 2);
    if (!hyphen?.isRangeHyphen || !high) {
      out += low.spelled;
      continue;
    }
    out +=
      low.isSet || high.isSet
        ? low.spelled + hyphen.spelled + high.spelled
        : low.spelled + HYPHEN + high.spelled;
    at += 2;
  }
  return out;
}

/** Where the class opened at `open` closes: its first unescaped `]`, or the end of the pattern. */
function ClassEnd(pattern: string, open: number): number {
  for (let at = open + 1; at < pattern.length; at++) {
    if (pattern[at] === ESCAPE) {
      at++;
    } else if (pattern[at] === CLASS_CLOSE) {
      return at;
    }
  }
  return pattern.length;
}

function Translate(pattern: string, rewrites: Rewrites): string {
  let out = "";
  for (let at = 0; at < pattern.length; at++) {
    const char = pattern[at];
    if (char === ESCAPE && at + 1 < pattern.length) {
      const escaped = pattern[at + 1];
      out += rewrites.escapes.get(escaped) ?? char + escaped;
      at++;
      continue;
    }
    if (char === CLASS_OPEN) {
      const end = ClassEnd(pattern, at);
      out += `${CLASS_OPEN}${TranslateClass(pattern.slice(at + 1, end), rewrites)}${pattern.slice(end, end + 1)}`;
      at = end;
      continue;
    }
    out += rewrites.syntax.get(char) ?? char;
  }
  return out;
}

/**
 * Rewrites a JavaScript pattern into an engine's flavour, following escapes and classes. Only a
 * literal pattern reaches it: a pattern the statement computes is bound as it is.
 */
export function PatternTranslator(
  flavour: PatternFlavour,
): (pattern: string) => string {
  const rewrites = RewritesOf(flavour);
  return (pattern) => Translate(pattern, rewrites);
}
