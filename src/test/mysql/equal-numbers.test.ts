import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { AcquireConnection, GetDialect } from "../../connection";
import { type Sql, join, param, sql } from "../../statement";
import { Compiled } from "../compiled";
import { VETTED_NUMBERS as NUMBERS } from "../json-draw";
import { Run, StoredTable } from "../tables";

const SCHEMA_ID = "equal_numbers";

/** Spellings of numbers beyond the doubles, which MariaDB stores as written and MySQL refuses. */
const OVERFLOWS = ["1e309", "1E309", "1e+309", "10e308", "-1e309"] as const;

/** The values {@link OVERFLOWS} spell: four spellings of 10^309 and one of -10^309. */
const OVERFLOW_VALUES = 2;

/** The ordered pairs of {@link OVERFLOWS} of one value: 4 × 4 and 1 × 1. */
const OVERFLOW_PAIRS = 17;

const SIGNED_MIN = -(2n ** 63n);
const UNSIGNED_MAX = 2n ** 64n - 1n;

/**
 * The value MySQL compares a number by: an integer literal from -2^63 to 2^64 - 1 exactly, and any
 * other number as the double it parses to, an integral one by the digits of its shortest decimal.
 * Each integral number of {@link NUMBERS} is below 10^21, which JavaScript writes without an exponent.
 */
function MysqlValue(text: string): bigint | number {
  if (/^-?[0-9]+$/.test(text)) {
    const exact = BigInt(text);
    if (exact >= SIGNED_MIN && exact <= UNSIGNED_MAX) {
      return exact;
    }
  }
  const double = Number(text);
  return Number.isInteger(double) ? BigInt(double.toString()) : double;
}

/** Whether MySQL finds two numbers equal: neither below the other. */
function Same(left: string, right: string): boolean {
  const [l, r] = [MysqlValue(left), MysqlValue(right)];
  return !(l < r) && !(l > r);
}

/** What `lt`, `eq`, `gt`, `le` and `ge` answer for two numbers, as MySQL compares them. */
function Order(left: string, right: string): string {
  const [l, r] = [MysqlValue(left), MysqlValue(right)];
  const same = Same(left, right);
  return JSON.stringify([l < r, same, l > r, l < r || same, l > r || same]);
}

interface Pair {
  _id: string;
  l?: number;
  r?: number;
  la?: number[];
  ra?: number[];
}

interface Single {
  _id: string;
  n?: number;
  na?: number[];
}

const schema = new Schema<{
  pairs: Pair;
  singles: Single;
  overflows: Single;
  overflowPairs: Pair;
  wrapped: Single;
}>(SCHEMA_ID, {
  pairs: { fields: {}, indexes: {} },
  singles: { fields: {}, indexes: {} },
  overflows: { fields: {}, indexes: {} },
  overflowPairs: { fields: {}, indexes: {} },
  wrapped: { fields: {}, indexes: {} },
});

/** Each ordered pair of numbers MySQL finds equal, as `left right` texts. */
const EQUAL = NUMBERS.flatMap((left) =>
  NUMBERS.filter((right) => Same(left, right)).map(
    (right) => `${left} ${right}`,
  ),
).sort();

/** The texts of the numbers at `indexes`, joined by a space. */
function Texts(indexes: readonly string[]): string {
  return indexes.map((index) => NUMBERS[Number(index)]).join(" ");
}

/** Rows of `table` with their `_id` and their undeclared keys, in the default instance. */
function Insert(table: string, rows: readonly (readonly [string, Sql])[]): Sql {
  const values = rows.map(([id, extra]) => sql`(${param(id)}, '', ${extra})`);
  return sql`INSERT INTO ${StoredTable(SCHEMA_ID, table)} (_id, _instance, _extra) VALUES ${join(values, sql`, `)}`;
}

/** A number's JSON text as the server parses it. */
function Parsed(text: string): Sql {
  return sql`JSON_EXTRACT(${param(text)}, '$')`;
}

/** Every ordered pair of `numbers` as a row holding scalars `l`/`r` and single-item arrays `la`/`ra`. */
function PairRows(
  numbers: readonly string[],
): readonly (readonly [string, Sql])[] {
  return numbers.flatMap((left, l) =>
    numbers.map(
      (right, r) =>
        [
          `${l}-${r}`,
          sql`JSON_OBJECT('l', ${Parsed(left)}, 'r', ${Parsed(right)}, 'la', JSON_ARRAY(${Parsed(left)}), 'ra', JSON_ARRAY(${Parsed(right)}))`,
        ] as const,
    ),
  );
}

/** Each entry of `numbers` as a row holding scalar `n` and single-item array `na`. */
function SingleRows(
  numbers: readonly string[],
): readonly (readonly [string, Sql])[] {
  return numbers.map(
    (number, index) =>
      [
        String(index),
        sql`JSON_OBJECT('n', ${Parsed(number)}, 'na', JSON_ARRAY(${Parsed(number)}))`,
      ] as const,
  );
}

describe("eq on JSON numbers another writer spelled", function () {
  this.timeout(30_000);

  before(async () => {
    await schema.instance().table("pairs").delete().run();
    await schema.instance().table("singles").delete().run();
    await Run(Insert("pairs", PairRows(NUMBERS)));
    await Run(Insert("singles", SingleRows(NUMBERS)));
  });

  it("answers as MySQL's JSON = between two keys of a row", async () => {
    const ids = await schema
      .instance()
      .table("pairs")
      .filter((row) => row.key("l").eq(row.key("r")))
      .map((row) => row.key("_id"))
      .run();
    expect(ids.map((id) => Texts(id.split("-"))).sort()).to.deep.equal(EQUAL);
  });

  it("takes every spelling of zero for false", async () => {
    const singles = schema.instance().table("singles");
    const untrue = await singles.filter((row) => row.key("n").not()).run();
    expect(
      Texts(untrue.map(({ _id }) => _id).sort((l, r) => +l - +r)),
    ).to.equal(NUMBERS.filter((text) => Number(text) === 0).join(" "));
  });

  it("answers as MySQL's JSON = between two arrays of one number", async () => {
    const ids = await schema
      .instance()
      .table("pairs")
      .filter((row) => row.key("la").eq(row.key("ra")))
      .map((row) => row.key("_id"))
      .run();
    expect(ids.map((id) => Texts(id.split("-"))).sort()).to.deep.equal(EQUAL);
  });

  it("answers as MySQL's JSON = between two arrays of one number in a join that hashes them", async () => {
    const pairs = await schema
      .instance()
      .table("singles")
      .joinInner(
        schema.instance().table("singles"),
        (left, right) => left.key("na").eq(right.key("na")),
        (left, right) => ({ left: left.key("_id"), right: right.key("_id") }),
      )
      .run();
    expect(
      pairs.map(({ left, right }) => Texts([left, right])).sort(),
    ).to.deep.equal(EQUAL);
  });

  it("orders two keys of a row as MySQL's JSON orderings do", async () => {
    const rows = await schema
      .instance()
      .table("pairs")
      .map((row) => ({
        id: row.key("_id"),
        lt: row.key("l").lt(row.key("r")),
        eq: row.key("l").eq(row.key("r")),
        gt: row.key("l").gt(row.key("r")),
        le: row.key("l").le(row.key("r")),
        ge: row.key("l").ge(row.key("r")),
      }))
      .run();
    const read = rows
      .map(({ id, lt, eq, gt, le, ge }) => {
        const [left, right] = Texts(id.split("-")).split(" ");
        return `${left} ${right} ${JSON.stringify([lt, eq, gt, le, ge])}`;
      })
      .sort();
    const expected = NUMBERS.flatMap((left) =>
      NUMBERS.map((right) => `${left} ${right} ${Order(left, right)}`),
    ).sort();
    expect(read).to.deep.equal(expected);
  });

  it("answers as MySQL's JSON = in a join that hashes the key", async () => {
    const pairs = await schema
      .instance()
      .table("singles")
      .joinInner(
        schema.instance().table("singles"),
        (left, right) => left.key("n").eq(right.key("n")),
        (left, right) => ({ left: left.key("_id"), right: right.key("_id") }),
      )
      .run();
    expect(
      pairs.map(({ left, right }) => Texts([left, right])).sort(),
    ).to.deep.equal(EQUAL);
  });
});

describe("eq on JSON numbers beyond the doubles", function () {
  this.timeout(30_000);

  before(async function () {
    if (GetDialect().id !== "mariadb") {
      this.skip();
    }
    await schema.instance().table("overflows").delete().run();
    await schema.instance().table("overflowPairs").delete().run();
    await Run(Insert("overflows", SingleRows(OVERFLOWS)));
    await Run(Insert("overflowPairs", PairRows(OVERFLOWS)));
  });

  it("finds in a join that hashes the key the pairs eq finds between two keys of a row", async () => {
    const joined = await schema
      .instance()
      .table("overflows")
      .joinInner(
        schema.instance().table("overflows"),
        (left, right) => left.key("n").eq(right.key("n")),
        (left, right) => ({ left: left.key("_id"), right: right.key("_id") }),
      )
      .run();
    const equal = await schema
      .instance()
      .table("overflowPairs")
      .filter((row) => row.key("l").eq(row.key("r")))
      .map((row) => row.key("_id"))
      .run();
    expect(
      joined.map(({ left, right }) => `${left}-${right}`).sort(),
    ).to.deep.equal(equal.sort());
  });

  it("keeps one value per number eq finds equal, at the top and in an array", async () => {
    const overflows = () => schema.instance().table("overflows");
    const pairs = () => schema.instance().table("overflowPairs");
    const counts = await Promise.all([
      overflows().distinct("n").count().run(),
      overflows().distinct("na").count().run(),
      pairs()
        .filter((row) => row.key("l").eq(row.key("r")))
        .count()
        .run(),
      pairs()
        .filter((row) => row.key("la").eq(row.key("ra")))
        .count()
        .run(),
    ]);
    expect(counts).to.deep.equal([
      OVERFLOW_VALUES,
      OVERFLOW_VALUES,
      OVERFLOW_PAIRS,
      OVERFLOW_PAIRS,
    ]);
  });

  it("compares them without a warning", async () => {
    const overflows = () => schema.instance().table("overflows");
    const pairs = () => schema.instance().table("overflowPairs");
    const reads = [
      overflows().joinInner(
        overflows(),
        (left, right) => left.key("n").eq(right.key("n")),
        (left) => left.key("_id"),
      ),
      overflows().distinct("n"),
      overflows().distinct("na"),
      overflows().filter((row) => row.key("n").not()),
      overflows().group("n", (rows) => ({ size: rows.count() })),
      pairs().filter((row) => row.key("l").eq(row.key("r"))),
      pairs().filter((row) => row.key("la").eq(row.key("ra"))),
      pairs().filter((row) => row.key("la").includes(row.key("r"))),
    ];
    const held = await AcquireConnection();
    const warnings: number[] = [];
    try {
      for (const read of reads) {
        await held.read(Compiled(read));
        const [counted] = await held.read(sql`SELECT @@warning_count AS w`);
        warnings.push(Number(counted?.get("w")));
      }
    } finally {
      held.release();
    }
    expect(warnings).to.deep.equal(reads.map(() => 0));
  });
});

/**
 * Numbers whose exponent passes a 64-bit integer, which `JSON_NORMALIZE` wraps to the other end:
 * two that cast to 0, two that cast to the greatest double, and one whose exponent passes the 65
 * digits a decimal holds, which keeps its own text as {@link OVERFLOWS} do.
 */
const WRAPPED = [
  "0",
  "0.5e-9223372036854775808",
  "17.976931348623157e99999999999999999999999",
  "179.76931348623157e99999999999999999999999",
  `1e${"9".repeat(66)}`,
] as const;

describe("eq on JSON numbers whose exponent passes a 64-bit integer", function () {
  this.timeout(30_000);

  before(async function () {
    if (GetDialect().id !== "mariadb") {
      this.skip();
    }
    await schema.instance().table("wrapped").delete().run();
    await Run(
      Insert(
        "wrapped",
        WRAPPED.map(
          (number, index) =>
            [String(index), sql`JSON_OBJECT('n', ${Parsed(number)})`] as const,
        ),
      ),
    );
  });

  it("keys each as MariaDB's cast reads it, without a warning", async () => {
    const wrapped = () => schema.instance().table("wrapped");
    const held = await AcquireConnection();
    try {
      const [values] = await held.read(
        Compiled(wrapped().distinct("n").count()),
      );
      const [counted] = await held.read(sql`SELECT @@warning_count AS w`);
      const zeros = await wrapped()
        .filter((row) => row.key("n").eq(0))
        .map((row) => row.key("_id"))
        .run();
      expect({
        values: Number([...(values?.entries() ?? [])][0]?.[1]),
        warnings: Number(counted?.get("w")),
        zeros: zeros.sort(),
      }).to.deep.equal({ values: 3, warnings: 0, zeros: ["0", "1"] });
    } finally {
      held.release();
    }
  });
});
