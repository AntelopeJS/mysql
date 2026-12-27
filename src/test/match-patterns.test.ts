import assert from "node:assert/strict";

import { GetDialect } from "../connection";
import {
  ClassFuzzCases,
  KnowsPatterns,
  Mismatches,
  type PatternCase,
} from "./match-patterns";
import { ValueStageTable } from "./value-stage-table";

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
  [VERTICAL_TAB, "^\\v$"],
  ["\n", "^\\v$"],
  [BACKSPACE, "^[\\b]$"],
  [ARABIC_THREE, "^[\\d]$"],
  ["é", "^[\\w-]$"],
  [ARABIC_THREE, "^[^\\d]$"],
  ["5", "^[\\D]$"],
  [BYTE_ORDER_MARK, "^[\\s]$"],
];

/** Patterns `LIKE` cannot tell, which an SQL Server before 2025 refuses. */
const BEYOND_LIKE_CASES: readonly PatternCase[] = [
  ["aé", "a\\b"],
  ["ab", "a\\B"],
  ["é a", "\\bé"],
  ["a@b-c.com", "^[\\w-.]+@([\\w-]+\\.)+[\\w-]{2,4}$"],
  ["a.b+c@d.co", "^[\\w.+-]+@[\\w-]+\\.[\\w.-]+$"],
  ["my-host.example", "^[\\w-]+(\\.[\\w-]+)*$"],
];

/** A hyphen beside a class escape inside a class, which JavaScript reads as a hyphen and never as a range. */
const HYPHEN_CASES: readonly PatternCase[] = [
  ["a.b-c_9", "^[\\w-.]+$"],
  ["a b", "^[\\w-.]+$"],
  ["é", "^[\\w-.]+$"],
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
];

describe("A match of a literal pattern", function () {
  this.timeout(30_000);
  before(() => table.setup());
  after(() => table.teardown());

  it("reads a named capture group, which PostgreSQL's engine refuses", async function () {
    if (GetDialect().id === "postgres" || !(await KnowsPatterns())) {
      this.skip();
    }
    assert.deepEqual(await Mismatches(table, [["ab", "(?<first>a)b"]]), []);
  });

  it("matches a JavaScript class escape the way JavaScript does, with ASCII digits and word characters and its own whitespace", async () => {
    assert.deepEqual(await Mismatches(table, CLASS_ESCAPE_CASES), []);
  });

  it("reads word boundaries and repeated groups as JavaScript does", async function () {
    if (!(await KnowsPatterns())) {
      this.skip();
    }
    assert.deepEqual(await Mismatches(table, BEYOND_LIKE_CASES), []);
  });

  it("matches every text by an empty pattern", async () => {
    assert.deepEqual(
      await Mismatches(table, [
        ["a", ""],
        ["", ""],
      ]),
      [],
    );
  });

  it("matches a hyphen beside a class escape in a class as a hyphen, as JavaScript does", async () => {
    assert.deepEqual(await Mismatches(table, HYPHEN_CASES), []);
  });

  it("matches every class of class escapes, hyphens and range ends as JavaScript does", async () => {
    assert.deepEqual(await Mismatches(table, ClassFuzzCases()), []);
  });
});
