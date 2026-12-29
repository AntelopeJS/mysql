/** Characters as the UTF-16 units JavaScript matches a pattern by, in ranges in order that never touch. */
export type CharSet = readonly (readonly [low: number, high: number])[];

const LAST = 0xffff;

export function SetOf(...ranges: CharSet): CharSet {
  const merged: [number, number][] = [];
  for (const [low, high] of ranges.toSorted((a, b) => a[0] - b[0])) {
    const before = merged.at(-1);
    if (before && low <= before[1] + 1) {
      before[1] = Math.max(before[1], high);
    } else {
      merged.push([low, high]);
    }
  }
  return merged;
}

export function CharsOf(text: string): CharSet {
  return SetOf(
    ...Array.from({ length: text.length }, (_, index) => {
      const unit = text.charCodeAt(index);
      return [unit, unit] as const;
    }),
  );
}

export function Complement(set: CharSet): CharSet {
  const gaps: [number, number][] = [];
  let from = 0;
  for (const [low, high] of set) {
    if (low > from) {
      gaps.push([from, low - 1]);
    }
    from = high + 1;
  }
  if (from <= LAST) {
    gaps.push([from, LAST]);
  }
  return gaps;
}

const LAST_ASCII = 0x7f;

/**
 * Every character of the set in upper case, where that is one character. One past ASCII is kept as
 * well, since the server's `UPPER` leaves some as they are that JavaScript raises, such as `µ`.
 */
export function UpperCased(set: CharSet): CharSet {
  const units: [number, number][] = [];
  for (const [low, high] of set) {
    for (let unit = low; unit <= high; unit += 1) {
      const upper = String.fromCharCode(unit).toUpperCase();
      const to = upper.length === 1 ? upper.charCodeAt(0) : unit;
      units.push([to, to]);
      if (unit > LAST_ASCII) {
        units.push([unit, unit]);
      }
    }
  }
  return SetOf(...units);
}

export function Overlaps(left: CharSet, right: CharSet): boolean {
  return left.some(([low, high]) =>
    right.some(([from, to]) => low <= to && from <= high),
  );
}

export const ALL: CharSet = [[0, LAST]];
export const LINE_ENDS = CharsOf("\n\r\u2028\u2029");
export {
  DIGIT_RANGES as DIGITS,
  SPACE_RANGES as SPACES,
  WORD_RANGES as WORD,
} from "../javascript-pattern";
