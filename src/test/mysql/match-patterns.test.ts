import assert from "node:assert/strict";

import { Mismatches, type PatternCase } from "../match-patterns";
import { ValueStageTable } from "../value-stage-table";

const table = ValueStageTable("match-patterns");

const ARABIC_THREE = String.fromCodePoint(0x663);
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);
const NO_BREAK_SPACE = String.fromCodePoint(0xa0);
const NEXT_LINE = String.fromCodePoint(0x85);
const VERTICAL_TAB = String.fromCodePoint(0x0b);
const BACKSPACE = String.fromCodePoint(0x08);

const CLASS_ESCAPE_CASES: readonly PatternCase[] = [
  [ARABIC_THREE, "^\\d$"],
  ["7", "^\\d$"],
  [ARABIC_THREE, "^\\D$"],
  ["é", "^\\w$"],
  ["_", "^\\w$"],
  ["é", "^\\W$"],
  [BYTE_ORDER_MARK, "^\\s$"],
  [NEXT_LINE, "^\\s$"],
  [NO_BREAK_SPACE, "^\\s$"],
  [NEXT_LINE, "^\\S$"],
  ["aé", "a\\b"],
  ["ab", "a\\B"],
  [VERTICAL_TAB, "^\\v$"],
  ["\n", "^\\v$"],
  [BACKSPACE, "^[\\b]$"],
  [ARABIC_THREE, "^[\\d]$"],
  ["é", "^[\\w-]$"],
  [ARABIC_THREE, "^[^\\d]$"],
  ["5", "^[\\D]$"],
  [BYTE_ORDER_MARK, "^[\\s]$"],
];

/** A hyphen beside a class escape inside a class, which JavaScript reads as a hyphen and never as a range. */
const HYPHEN_CASES: readonly PatternCase[] = [
  ["a", "^[\\w-.]$"],
  [".", "^[\\w-.]$"],
  ["-", "^[\\w-.]$"],
  ["-", "^[\\w-]$"],
  ["-", "^[-\\w]$"],
  [" ", "^[\\s-.]$"],
  ["-", "^[\\s-.]$"],
  ["/", "^[\\d-/]$"],
  ["a", "^[\\W-.]$"],
  ["-", "^[\\W-.]$"],
  ["a", "^[\\w-\\d]$"],
  ["-", "^[\\w-\\d]$"],
  ["`", "^[\\w-a]$"],
  ["-", "^[\\w-a]$"],
  ["@", "^[.-\\w]$"],
  ["-", "^[.-\\w]$"],
  ["Q", "^[a-c\\d-z]$"],
  ["-", "^[a-c\\d-z]$"],
  ["b", "^[\\d-a-f]$"],
  ["5", "^[\\s-0-9]+$"],
  ["5", "^[\\s-.-9]$"],
  ["b", "^[\\d-a-z]$"],
  ["q", "^[\\d-a-z]$"],
  ["a", "^[\\d-a-z]$"],
  ["b", "^[\\s-a-c]$"],
  ["#", "^[\\w-!-%]$"],
  ["5", "^[\\w-!-%]$"],
  ["b", "^[.-\\w-a-c]$"],
  [".", "^[\\d--e]$"],
  ["a", "^[\\w--0]$"],
  [".", "^[--e]$"],
  ["-", "^[---]$"],
  ["a@b-c.com", "^[\\w-.]+@([\\w-]+\\.)+[\\w-]{2,4}$"],
  ["a.b+c@d.co", "^[\\w.+-]+@[\\w-]+\\.[\\w.-]+$"],
  ["my-host.example", "^[\\w-]+(\\.[\\w-]+)*$"],
];

/** The members a class of the fuzz below is built from: class escapes, hyphens and range ends. */
const CLASS_PARTS = ["\\d", "\\w", "\\s", "\\D", "-", ".", "a", "e", "0"];

/** Texts on every side of those members: digits, letters, a space, a hyphen, a dot and punctuation. */
const CLASS_TEXTS = [
  "-",
  ".",
  "/",
  "0",
  "5",
  "a",
  "b",
  "e",
  "f",
  "_",
  " ",
  "#",
];

/** Whether JavaScript accepts a pattern, which it does not for a range whose ends are out of order. */
function IsPattern(pattern: string): boolean {
  try {
    RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

/** Every class of three members, and every fifth of four, that JavaScript accepts, against each text. */
function ClassFuzzCases(): PatternCase[] {
  const bodies = (length: number): string[] =>
    length === 0
      ? [""]
      : bodies(length - 1).flatMap((body) =>
          CLASS_PARTS.map((part) => body + part),
        );
  const patterns = [
    ...bodies(3),
    ...bodies(4).filter((_, index) => index % 5 === 0),
  ]
    .map((body) => `^[${body}]$`)
    .filter(IsPattern);
  return patterns.flatMap((pattern) =>
    CLASS_TEXTS.map((text): PatternCase => [text, pattern]),
  );
}

describe("A match on MySQL and MariaDB", function () {
  this.timeout(30_000);
  before(() => table.setup());
  after(() => table.teardown());

  it("reads a named capture group, which PostgreSQL's engine refuses", async () => {
    assert.deepEqual(await Mismatches(table, [["ab", "(?<first>a)b"]]), []);
  });

  it("matches a JavaScript class escape the way JavaScript does, with ASCII digits and word characters and its own whitespace", async () => {
    assert.deepEqual(await Mismatches(table, CLASS_ESCAPE_CASES), []);
  });

  it("matches a hyphen beside a class escape in a class as a hyphen, as JavaScript does", async () => {
    assert.deepEqual(await Mismatches(table, HYPHEN_CASES), []);
  });

  it("matches every class of class escapes, hyphens and range ends as JavaScript does", async () => {
    assert.deepEqual(await Mismatches(table, ClassFuzzCases()), []);
  });
});
