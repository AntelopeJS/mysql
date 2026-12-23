import { expect } from "chai";
import { ValueProxy } from "@antelopejs/interface-database";

import { Read } from "../../connection";
import { sql } from "../../statement";
import {
  ClassFuzzCases,
  Mismatches,
  type PatternCase,
} from "../match-patterns";
import { First, ValueStageTable } from "../value-stage-table";

const table = ValueStageTable("sqlserver-match-patterns");

/** The compatibility level of SQL Server 2025, whose databases know regular expressions. */
const KNOWS_PATTERNS = 170;

const NO_BREAK_SPACE = String.fromCodePoint(0xa0);
const LINE_SEPARATOR = String.fromCodePoint(0x2028);

/** Patterns people search by, each with texts on both sides of it. */
const CASES: readonly PatternCase[] = [
  ["a fjord", "fjord"],
  ["a fjard", "fjord"],
  ["fjord", "^fjord$"],
  ["fjord ", "^fjord$"],
  ["fjords", "^fjord"],
  ["a fjord", "fjord$"],
  ["100%", "0%$"],
  ["100", "0%$"],
  ["a_b", "a_b"],
  ["axb", "a_b"],
  ["a[b", "a\\[b"],
  ["a]b", "a[\\]]b"],
  ["a^b", "a[\\^]b"],
  ["a\\b", "a\\\\b"],
  ["grey", "gr[ae]y"],
  ["griy", "gr[ae]y"],
  ["gray", "gr(a|e)y"],
  ["bird", "cat|dog|bird"],
  ["fish", "cat|dog|bird"],
  ["cat fish", "^(cat|dog)"],
  ["a cat", "^cat|dog$"],
  ["color", "colou?r"],
  ["colouur", "colou?r"],
  ["B", "[a-c]"],
  ["2026-12-23", "^\\d{4}-\\d{2}-\\d{2}$"],
  ["2026-12-3", "^\\d{4}-\\d{2}-\\d{2}$"],
  ["12345", "^\\d+$"],
  ["123a5", "^\\d+$"],
  ["", "^\\d+$"],
  ["", "^\\d*$"],
  ["x-9", "^[a-z]-\\d+$"],
  ["abc", "^[^0-9]+$"],
  ["ab1", "^[^0-9]+$"],
  ["one two", "one.*two"],
  ["one\ntwo", "one.*two"],
  ["one\r\nis one, two", "one.*two"],
  [`one${LINE_SEPARATOR}two`, "one.*two"],
  ["one\ntwo", "^one.*two$"],
  ["one\ntwo", "^one.*"],
  ["one\ntwo", "one[^]*two"],
  ["one\ntwo", "one[\\s\\S]*two"],
  ["\n", "^.$"],
  ["é", "^.$"],
  ["a b", "a\\sb"],
  [`a${NO_BREAK_SPACE}b`, "a\\sb"],
  ["ab", "a\\sb"],
  ["", ""],
  ["anything", ""],
  ["a", "^$"],
  ["aaa", "^a{2,3}$"],
  ["aaaa", "^a{2,3}$"],
  ["a", "a$b"],
  ["ab", "a^b"],
];

/** Patterns that ask for more than `LIKE` tells, and that every regular expression reads. */
const BEYOND_LIKE: readonly PatternCase[] = [
  ["xababc", "(ab)+c"],
  ["xc", "(ab)+c"],
  ["x12y", "x[0-9]+y"],
  ["x1a2y", "x[0-9]+y"],
  ["a word", "\\bword\\b"],
  ["a sword", "\\bword\\b"],
];

async function KnowsPatterns(): Promise<boolean> {
  const [row] = await Read(
    sql`SELECT compatibility_level AS level FROM sys.databases WHERE database_id = DB_ID()`,
  );
  return Number(row.get("level")) >= KNOWS_PATTERNS;
}

/** What the row's text answers to a pattern, or why the module does not test it. */
function Answer(
  text: string,
  pattern: string,
): Promise<boolean | string | undefined> {
  return First(
    table
      .rows()
      .map(() => ValueProxy.constant(text).match(pattern))
      .run(),
  ).catch((err: unknown) => String(err));
}

describe("A match on SQL Server", function () {
  this.timeout(60_000);
  before(() => table.setup());
  after(() => table.teardown());

  it("answers the patterns people search by as JavaScript does", async () => {
    expect(await Mismatches(table, CASES)).to.deep.equal([]);
  });

  it("answers every class of class escapes, hyphens and range ends as JavaScript does", async () => {
    expect(await Mismatches(table, ClassFuzzCases())).to.deep.equal([]);
  });

  it("ignores case behind (?i), as the other engines do", async () => {
    expect(await Answer("Les ÉCOLES", "(?i)école")).to.equal(true);
    expect(await Answer("Les ÉCOLES", "école")).to.equal(false);
    expect(await Answer("ABC", "(?i)^[a-c]+$")).to.equal(true);
  });

  it("answers a pattern LIKE cannot tell where the database knows regular expressions, and refuses it by name elsewhere", async () => {
    if (await KnowsPatterns()) {
      expect(await Mismatches(table, BEYOND_LIKE)).to.deep.equal([]);
      return;
    }
    for (const [text, pattern] of BEYOND_LIKE) {
      expect(await Answer(text, pattern), pattern).to.contain(
        `only SQL Server 2025 has regular expressions, in a database of compatibility level 170: the pattern '${pattern}'`,
      );
    }
  });
});
