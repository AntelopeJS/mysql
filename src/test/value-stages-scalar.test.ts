import assert from "node:assert/strict";
import { ValueProxy } from "@antelopejs/interface-database";

import { KnowsPatterns, Mismatches, type PatternCase } from "./match-patterns";
import { OnMysql, OnPostgres, OnSqlServer } from "./native-sql";
import { First, ValueStageTable } from "./value-stage-table";

const table = ValueStageTable("value-stages-scalar");

/** Whole and fractional, on both sides of the digits a decimal, a bigint and a double each hold. */
const WIDE_NUMBERS: readonly number[] = [
  0.1,
  1e-7,
  -7.25,
  1e15,
  1e15 + 0.5,
  -1234567890123456,
  2 ** 53,
  2 ** 53 + 4,
  -(2 ** 53 + 4),
  123456789012345680,
  1e18,
  2 ** 60,
  2 ** 63,
  1e21,
  1.7976931348623157e308,
];

const INT32_OPERANDS: readonly (readonly [number, number])[] = [
  [5, 3],
  [-1, 5],
  [2 ** 31, 1],
  [-(2 ** 31), -1],
  [4294967295, 1],
  [1e10, 3],
  [-7.9, 3.2],
  [2 ** 53, 7],
  [1e300, 1],
  [-6, 33],
  [-8, 1],
  [0, 31],
];

async function Bitwise(left: number, right: number) {
  return First(
    table
      .rows()
      .map(() => ({
        and: ValueProxy.constant(left).band(right),
        or: ValueProxy.constant(left).bor(right),
        xor: ValueProxy.constant(left).bxor(right),
        not: ValueProxy.constant(left).bnot(),
        left: ValueProxy.constant(left).blshift(right),
        right: ValueProxy.constant(left).brshift(right),
        signed: ValueProxy.constant(left).brshiftPreserveSign(right),
      }))
      .run(),
  );
}

/** An empty separator splits nothing here, where JavaScript cuts the text into its units. */
function Pieces(text: string, separator = " "): string[] {
  return separator === "" ? [text] : text.split(separator);
}

function Expected(left: number, right: number) {
  return {
    and: left & right,
    or: left | right,
    xor: left ^ right,
    not: ~left,
    left: left << right,
    right: left >>> right,
    signed: left >> right,
  };
}

describe("The numeric stages", function () {
  this.timeout(30_000);
  before(() => table.setup());
  after(() => table.teardown());

  it("read an operand as ToInt32 does, wrapped and signed, so each bitwise result is JavaScript's", async () => {
    for (const [left, right] of INT32_OPERANDS) {
      assert.deepEqual(
        await Bitwise(left, right),
        Expected(left, right),
        `${left} and ${right}`,
      );
    }
  });

  it("keep every digit of a number in a document the server builds", async () => {
    for (const number of WIDE_NUMBERS) {
      assert.deepEqual(
        await First(
          table
            .rows()
            .map(() => ({ number: ValueProxy.constant(number).mul(1) }))
            .run(),
        ),
        { number },
      );
    }
  });

  it("answer NULL for a zero divisor rather than failing the statement", async () => {
    assert.deepEqual(
      await First(
        table
          .rows()
          .map(() => ({
            div: ValueProxy.constant(7).div(0),
            mod: ValueProxy.constant(7).mod(0),
          }))
          .run(),
      ),
      { div: null, mod: null },
    );
  });

  it("take the sign of the dividend for mod and round halves up, as JavaScript does", async () => {
    assert.deepEqual(
      await First(
        table
          .rows()
          .map(() => ({
            mod: ValueProxy.constant(-7).mod(3),
            halfUp: ValueProxy.constant(2.5).round(),
            halfDown: ValueProxy.constant(-2.5).round(),
            ceil: ValueProxy.constant(-1.5).ceil(),
            floor: ValueProxy.constant(-1.5).floor(),
          }))
          .run(),
      ),
      { mod: -1, halfUp: 3, halfDown: -2, ceil: -1, floor: -2 },
    );
  });

  it("round and divide a number of more than 15 digits, and the one below a half, without losing a digit", async () => {
    assert.deepEqual(
      await First(
        table
          .rows()
          .map(() => ({
            odd: ValueProxy.constant(4503599627370497).round(),
            belowHalf: ValueProxy.constant(0.49999999999999994).round(),
            minusHalf: ValueProxy.constant(-1.5).round(),
            mod: ValueProxy.constant(1234567890123457).mod(1000),
          }))
          .run(),
      ),
      { odd: 4503599627370497, belowHalf: 0, minusHalf: -1, mod: 457 },
    );
  });

  it("move a date by seconds either way and measure the seconds between two", async () => {
    const born = new Date("2023-01-15T13:45:30.250Z");
    assert.deepEqual(
      await First(
        table
          .rows()
          .map((row) => ({
            later: row.key("bornAt").add(1.5),
            earlier: row.key("bornAt").sub(90),
            elapsed: row
              .key("bornAt")
              .sub(new Date("2023-01-15T13:44:00.000Z")),
          }))
          .run(),
      ),
      {
        later: new Date(born.getTime() + 1500),
        earlier: new Date(born.getTime() - 90_000),
        elapsed: 90.25,
      },
    );
  });
});

describe("The date stages", function () {
  this.timeout(30_000);
  before(() => table.setup());
  after(() => table.teardown());

  it("read every part in UTC, with the weekday from Monday 1 and the fraction of a second", async () => {
    assert.deepEqual(
      await First(
        table
          .rows()
          .map((row) => ({
            year: row.key("bornAt").year(),
            month: row.key("bornAt").month(),
            day: row.key("bornAt").day(),
            weekday: row.key("bornAt").dayofweek(),
            dayOfYear: row.key("bornAt").dayofyear(),
            hours: row.key("bornAt").hours(),
            minutes: row.key("bornAt").minutes(),
            seconds: row.key("bornAt").seconds(),
            timeOfDay: row.key("bornAt").timeofday(),
            epoch: row.key("bornAt").epoch(),
          }))
          .run(),
      ),
      {
        year: 2023,
        month: 1,
        day: 15,
        weekday: 7,
        dayOfYear: 15,
        hours: 13,
        minutes: 45,
        seconds: 30.25,
        timeOfDay: 49530.25,
        epoch: 1673790330.25,
      },
    );
  });

  it("read text with a zone offset as the instant new Date reads, before 1970 as after it", async () => {
    const texts = [
      "1500-03-01T12:00:00+02:00",
      "1960-01-01T00:00:00+02:00",
      "1960-01-01T00:00:00-05:30",
      "1969-12-31T23:00:00+01:00",
      "2024-06-01T12:00:00+02:00",
      "2200-06-01T00:00:00+02:00",
    ];
    const read = await First(
      table
        .rows()
        .map(() =>
          texts.map((text) => ValueProxy.constant<string | Date>(text).epoch()),
        )
        .run(),
    );
    assert.deepEqual(
      read,
      texts.map((text) => Date.parse(text) / 1000),
    );
  });

  it("read the offsets the engine takes, MySQL's from -14:00 to +14:00 but not -00:00, SQL Server's those and -00:00, and no instant for any other", async () => {
    const offsets = ["-14:00", "+14:00", "-00:00", "+14:01", "+05:60"];
    const read = await First(
      table
        .rows()
        .map(() =>
          offsets.map((offset) =>
            ValueProxy.constant<string | Date>(
              `2024-06-01T12:00:00${offset}`,
            ).epoch(),
          ),
        )
        .run(),
    );
    assert.deepEqual(read, [
      Date.parse("2024-06-01T12:00:00-14:00") / 1000,
      Date.parse("2024-06-01T12:00:00+14:00") / 1000,
      OnMysql() ? null : Date.parse("2024-06-01T12:00:00Z") / 1000,
      OnMysql() || OnSqlServer()
        ? null
        : Date.parse("2024-06-01T11:59:00+14:00") / 1000,
      null,
    ]);
  });

  it("read the parts in the zone named, a named one or an offset, and a date part after another stage in UTC again", async () => {
    assert.deepEqual(
      await First(
        table
          .rows()
          .map((row) => ({
            named: row.key("bornAt").hours("America/New_York"),
            offset: row.key("bornAt").minutes("+05:30"),
            crossesDay: ValueProxy.constant(
              new Date("2023-01-01T02:00:00Z"),
            ).year("America/New_York"),
            utc: row.key("bornAt").hours(),
          }))
          .run(),
      ),
      { named: 8, offset: 15, crossesDay: 2022, utc: 13 },
    );
  });
});

describe("Date parts away from UTC and from today", function () {
  this.timeout(30_000);
  before(() => table.setup());
  after(() => table.teardown());

  it("read a date part east and west of UTC, at the widest offset and before 1970", async () => {
    const evening = ValueProxy.constant(new Date("2023-12-31T22:30:00Z"));
    const early = ValueProxy.constant(new Date("1969-12-31T23:30:00Z"));
    assert.deepEqual(
      await First(
        table
          .rows()
          .map(() => ({
            east: evening.hours("+02:00"),
            eastYear: evening.year("+02:00"),
            west: evening.hours("-05:30"),
            widest: evening.hours("+14:00"),
            before: early.year("+01:00"),
          }))
          .run(),
      ),
      { east: 0, eastYear: 2024, west: 17, widest: 12, before: 1970 },
    );
  });

  it("read the day of the week at the last millisecond of a day, and before 1753", async () => {
    const day = (text: string) =>
      ValueProxy.constant(new Date(text)).dayofweek();
    assert.deepEqual(
      await First(
        table
          .rows()
          .map(() => ({
            last: day("2024-01-07T23:59:59.999Z"),
            next: day("2024-01-08T00:00:00.000Z"),
            early: day("1700-01-01T00:00:00.000Z"),
          }))
          .run(),
      ),
      { last: 7, next: 1, early: 5 },
    );
  });
});

/** What the module refuses on a database that has no regular expressions. */
const WORD_BOUNDARY = "\\b";
const NEXT_LINE = String.fromCodePoint(0x85);
const VERTICAL_TAB = String.fromCodePoint(0x0b);

const LINE_CASES: readonly PatternCase[] = [
  ["a\nb", "^a.b$"],
  [`a${VERTICAL_TAB}b`, "^a.b$"],
  [`a${NEXT_LINE}b`, "^a.b$"],
  ["a b", "^a.b$"],
  ["abc\n", "c$"],
  ["abc", "c$"],
  ["a b", "\\bb"],
  ["[", "[[]"],
  ["&", "[a&&b]"],
  ["Ab", "^ab$"],
];

/** Escapes by number, empty classes and braces that count nothing, which engines read otherwise or refuse. */
const ESCAPE_CASES: readonly PatternCase[] = [
  ["A", "^\\u0041$"],
  [".", "^\\u002e$"],
  ["A", "^\\u002e$"],
  ["é", "^[\\u00c0-\\u00ff]$"],
  ["a", "^[\\u00c0-\\u00ff]$"],
  ["😀", "^\\ud83d\\ude00$"],
  ["Ab", "^\\x41b$"],
  ["one\ntwo", "^one[^]*two$"],
  ["a", "[]"],
  ["a", "^a[]*$"],
  ["a]", "[]a]"],
  ["ab", "a{,3}b"],
  ["a{,3}b", "a{,3}b"],
  ["a{", "a{"],
  ["a}", "a}"],
  ["aab", "^a{1,2}b$"],
  ["aab", "^a{2}b$"],
  ["aab", "^a{3,}b$"],
];

describe("The string stages", function () {
  this.timeout(30_000);
  before(() => table.setup());
  after(() => table.teardown());

  it("change the case of non-ASCII text and count codepoints rather than code units", async () => {
    assert.deepEqual(
      await First(
        table
          .rows()
          .map(() => ({
            upper: ValueProxy.constant("éa").upcase(),
            lower: ValueProxy.constant("ÉA").downcase(),
            length: ValueProxy.constant("a😀b").strlen(),
          }))
          .run(),
      ),
      { upper: "ÉA", lower: "éa", length: 3 },
    );
  });

  it("count the codepoints past a NUL, which PostgreSQL stores in no text", async function () {
    if (OnPostgres()) {
      this.skip();
    }
    assert.equal(
      await First(
        table
          .rows()
          .map(() => ValueProxy.constant("a\0😀b").strlen())
          .run(),
      ),
      4,
    );
  });

  it("match a JavaScript pattern the way JavaScript does: `.` stops at four line terminators, `$` at the end", async () => {
    const isRead = await KnowsPatterns();
    const cases = LINE_CASES.filter(
      ([, pattern]) => isRead || !pattern.includes(WORD_BOUNDARY),
    );
    assert.deepEqual(await Mismatches(table, cases), []);
  });

  it("match a character by its number, an empty class and a brace that counts nothing the way JavaScript does", async () => {
    assert.deepEqual(await Mismatches(table, ESCAPE_CASES), []);
  });

  it("match against a pattern the statement computes, bound as it is, or refuse it where the database has no regular expressions", async () => {
    const matched = First(
      table
        .rows()
        .map((row) => row.key("name").match(row.key("name")))
        .run(),
    );
    if (await KnowsPatterns()) {
      assert.equal(await matched, true);
    } else {
      await assert.rejects(matched, /on SQL Server 2025 only/);
    }
  });

  it("concatenate with CONCAT, and answer NULL where an operand is NULL, never an OR", async () => {
    assert.deepEqual(
      await First(
        table
          .rows()
          .map((row) => ({
            both: row.key("name").concat("!"),
            missing: row.key("name").concat(row.key("name").add(null)),
          }))
          .run(),
      ),
      { both: "ada!", missing: null },
    );
  });

  it("split at every separator as JavaScript does, whatever characters the pieces and the separator hold, but an empty text into no piece on PostgreSQL", async () => {
    const cases: readonly (readonly [string, string | undefined, number?])[] = [
      ["a b c", undefined],
      ["a,b,,c", ","],
      ["", ","],
      [",", ","],
      ["aaa", "aa"],
      ["a\nbnc", "n"],
      ['say "hi"; \\ ok', ";"],
      ['x"y"z', '"'],
      ["a\\b\\c", "\\"],
      ["one, two, three", ", "],
      ["é-ü-😀", "-"],
      ["a\uFFFFb,c", ","],
      ["\u{10000},\u{10000}", ","],
      ["a,b,c,d", ",", 2],
      ["a,b,c,d", ",", 0],
      ["a😀b", ""],
    ];
    for (const [text, separator, maxSplits] of cases) {
      const expected =
        text === "" && OnPostgres()
          ? []
          : Pieces(text, separator).slice(0, maxSplits ?? undefined);
      assert.deepEqual(
        await First(
          table
            .rows()
            .map(() => ValueProxy.constant(text).split(separator, maxSplits))
            .run(),
        ),
        expected,
        `${JSON.stringify(text)} by ${JSON.stringify(separator)}`,
      );
    }
  });

  it("split an absent text into NULL", async () => {
    assert.equal(
      await First(
        table
          .rows()
          .map((row) => row.key("name").add(null).split(","))
          .run(),
      ),
      null,
    );
  });
});
