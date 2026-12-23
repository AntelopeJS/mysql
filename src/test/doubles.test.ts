import { expect } from "chai";
import { type RowDataPacket, createConnection } from "mysql2/promise";
import { Client } from "pg";
import type { AtomicUpdate } from "@antelopejs/interface-database/atomic";
import { Schema } from "@antelopejs/interface-database/schema";
import type { Table } from "@antelopejs/interface-database/selection";

import { GetOptions } from "../config";
import { Read } from "../connection";
import { IsDocument } from "../implementations/database/guards";
import { param, sql } from "../statement";
import { OnMysql, OnPostgres, OnSqlServer, OnSqlite } from "./native-sql";
import { PhysicalName, PhysicalTable, StoredTable } from "./tables";
import { QUIET_MS, SettlesWithin } from "./watch";

/**
 * Doubles MySQL 8.4's JSON text parser reads as a neighbour or as another number: a 17-digit
 * double, a sum that is not its decimal, the least subnormal, the greatest double and a negative
 * zero, which JSON text spells `0`.
 */
const DOUBLES = [
  123456789.12345679,
  0.1 + 0.2,
  5e-324,
  1.7976931348623157e308,
  -0,
];
const LONG = DOUBLES[0];

const LEAST_NORMAL = 2.2250738585072014e-308;

/**
 * The doubles a dedup answers, which reads a negative zero as the 0 that `eq` finds equal to it. SQL
 * Server computes with no subnormal, and reads one as 0.
 */
function Deduped(): number[] {
  const least = OnSqlServer() ? LEAST_NORMAL : Number.MIN_VALUE;
  return [...new Set(DOUBLES.map((value) => (value < least ? 0 : value)))];
}

/** A container of doubles, as each JSON column and undeclared object holds one. */
interface Numbers {
  list: number[];
  long: number;
  zero?: number;
}

interface Doc {
  _id: string;
  label?: string;
  revision?: string;
  n?: number;
  nums?: number[];
  meta?: Numbers;
  loose?: number[];
  one?: number;
  zero?: number;
  nested?: Numbers;
  copied?: number[];
  mapped?: number[];
}

/** Every shape a double is written in: declared columns, the overflow, and containers inside both. */
const WRITTEN = {
  n: LONG,
  nums: DOUBLES,
  meta: { list: DOUBLES, long: LONG, zero: -0 },
  loose: DOUBLES,
  one: LONG,
  zero: -0,
  nested: { list: DOUBLES, long: LONG },
};

const schema = new Schema<{ rows: Doc }>("doubles", {
  rows: {
    fields: { label: "string", n: "number", nums: "number[]", meta: "object" },
    indexes: {},
  },
});

function Rows(): Table<Doc> {
  return schema.instance().table("rows");
}

/** Reads every `-0` in a value as `0`, in place. */
function Unsigned<T extends object>(value: T): T {
  const entries: [string, unknown][] = Object.entries(value);
  for (const [key, held] of entries) {
    if (held === 0) {
      Object.assign(value, { [key]: 0 });
    } else if (Array.isArray(held) || IsDocument(held)) {
      Unsigned(held);
    }
  }
  return value;
}

/**
 * Values as the engine keeps them. Every engine but MySQL and MariaDB is sent JSON text, which spells
 * a negative zero `0`.
 */
function Kept<T extends object>(values: T): T {
  const zeroed: T = structuredClone(values);
  return OnMysql() ? zeroed : Unsigned(zeroed);
}

/** {@link Printed} on PostgreSQL. */
async function PrintedByPostgres(id: string): Promise<string> {
  const { namespace, table } = PhysicalName("doubles", "rows");
  const client = new Client({ connectionString: GetOptions().url });
  await client.connect();
  try {
    const { rows } = await client.query<{ doc: string }>(
      `SELECT (_extra || jsonb_build_object('n', n, 'nums', nums, 'meta', meta))::text AS doc FROM "${namespace}"."${table}" WHERE _instance = '' AND _id = $1`,
      [id],
    );
    return String(rows[0]?.doc);
  } finally {
    await client.end();
  }
}

/**
 * The row as the server prints it, its declared columns beside its undeclared keys, read by the
 * plain driver rather than by the adapter. The server prints each double it holds exactly.
 */
async function Printed(id: string): Promise<string> {
  if (OnPostgres()) {
    return PrintedByPostgres(id);
  }
  if (OnSqlite()) {
    const [row] = await Read(
      sql`SELECT json_set(_extra, '$.n', n, '$.nums', json(nums), '$.meta', json(meta)) AS doc FROM ${StoredTable("doubles", "rows")} WHERE _instance = '' AND _id = ${param(id)}`,
    );
    return String(row?.get("doc"));
  }
  if (OnSqlServer()) {
    const [row] = await Read(
      sql`SELECT CONCAT('{"n":', CONVERT(nvarchar(40), n, 3), ',"nums":', nums, ',"meta":', meta, CASE WHEN LEN(_extra) > 2 THEN ',' + SUBSTRING(_extra, 2, LEN(_extra)) ELSE '}' END) AS doc FROM ${StoredTable("doubles", "rows")} WHERE _instance = '' AND _id = ${param(id)}`,
    );
    return String(row?.get("doc"));
  }
  const connection = await createConnection(GetOptions().url);
  try {
    const [rows] = await connection.query<RowDataPacket[]>(
      `SELECT CAST(JSON_MERGE_PRESERVE(COALESCE(_extra, JSON_OBJECT()), JSON_OBJECT('n', n, 'nums', nums, 'meta', meta)) AS CHAR) AS doc FROM \`${PhysicalTable("doubles", "rows")}\` WHERE _instance = '' AND _id = ?`,
      [id],
    );
    return String(rows[0]?.doc);
  } finally {
    await connection.end();
  }
}

describe("a double written into JSON", function () {
  this.timeout(30_000);

  beforeEach(async () => {
    await Rows().delete().run();
  });

  it("is stored exactly by an insert", async () => {
    await Rows()
      .insert({ _id: "inserted", ...WRITTEN })
      .run();
    expect(await Rows().get("inserted").run()).to.deep.include(Kept(WRITTEN));
    expect(JSON.parse(await Printed("inserted"))).to.deep.include(
      Kept(WRITTEN),
    );
  });

  it("is stored exactly by an update", async () => {
    await Rows().insert({ _id: "updated" }).run();
    expect(await Rows().get("updated").update(WRITTEN).run()).to.equal(1);
    expect(await Rows().get("updated").run()).to.deep.include(Kept(WRITTEN));
    expect(JSON.parse(await Printed("updated"))).to.deep.include(Kept(WRITTEN));
  });

  it("is stored exactly by a replace", async () => {
    await Rows().insert({ _id: "replaced", label: "before" }).run();
    expect(await Rows().get("replaced").replace(WRITTEN).run()).to.equal(1);
    expect(await Rows().get("replaced").run()).to.deep.include(Kept(WRITTEN));
    expect(JSON.parse(await Printed("replaced"))).to.deep.include(
      Kept(WRITTEN),
    );
  });

  for (const conflict of ["update", "replace"] as const) {
    it(`is stored exactly by an insert that merges into an existing row with conflict '${conflict}'`, async () => {
      await Rows().insert({ _id: conflict, label: "before" }).run();
      await Rows()
        .insert({ _id: conflict, ...WRITTEN }, { conflict })
        .run();
      expect(await Rows().get(conflict).run()).to.deep.include(Kept(WRITTEN));
      expect(JSON.parse(await Printed(conflict))).to.deep.include(
        Kept(WRITTEN),
      );
    });
  }

  it("is stored exactly by an update computed from the row", async () => {
    await Rows().insert({ _id: "mapped", loose: DOUBLES }).run();
    const updated = await Rows()
      .get("mapped")
      .update((row) => ({
        ...WRITTEN,
        copied: row.key("loose"),
        mapped: row.key("loose").map((value) => value),
      }))
      .run();
    expect(updated).to.equal(1);
    const computed = Kept({ ...WRITTEN, copied: DOUBLES, mapped: DOUBLES });
    expect(await Rows().get("mapped").run()).to.deep.include(computed);
    expect(JSON.parse(await Printed("mapped"))).to.deep.include(computed);
  });

  it("is stored exactly by an atomic update's patch", async () => {
    await Rows().insert({ _id: "atomic", revision: "old" }).run();
    const update: AtomicUpdate<Doc> = {
      type: "update",
      revisionField: "revision",
      expectedRevision: "old",
      nextRevision: "new",
      patch: WRITTEN,
    };
    expect(await Rows().atomicMutation("atomic", update).run()).to.equal(
      "applied",
    );
    expect(await Rows().get("atomic").run()).to.deep.include(Kept(WRITTEN));
    expect(JSON.parse(await Printed("atomic"))).to.deep.include(Kept(WRITTEN));
  });
});

describe("a double read back from JSON", function () {
  this.timeout(30_000);

  beforeEach(async () => {
    await Rows().delete().run();
  });

  it("is read exactly through an array walk, a group and an ordered nested query", async () => {
    await Rows()
      .insert(
        DOUBLES.map((one, n) => ({
          _id: `r${n}`,
          label: "g",
          n,
          one,
          loose: DOUBLES,
        })),
      )
      .run();
    const [walked] = await Rows()
      .orderBy("n")
      .map((row) => row.key("loose").map((value) => value))
      .run();
    const [group] = await Rows()
      .group("label", (stream) => ({
        all: stream.map((row) => row.key("one")),
        distinct: stream.distinct("one"),
      }))
      .run();
    const [nested] = await Rows()
      .orderBy("n")
      .map(() => ({
        ones: Rows()
          .orderBy("n")
          .map((row) => row.key("one")),
      }))
      .run();
    expect(walked).to.deep.equal(Kept(DOUBLES));
    expect(group?.all).to.have.deep.members(Kept(DOUBLES));
    expect(group?.distinct).to.have.deep.members(Deduped());
    expect(nested?.ones).to.deep.equal(Kept(DOUBLES));
  });

  it("is delivered exactly by a change feed", async () => {
    const feed = Rows().changes().cursor();
    try {
      const first = feed.next();
      for (let probe = 0; !(await SettlesWithin(first, QUIET_MS)); probe++) {
        await Rows()
          .insert({ _id: `probe-${probe}` })
          .run();
      }
      await Rows()
        .insert({ _id: "watched", ...WRITTEN })
        .run();
      let delivered: Doc | undefined;
      while (delivered?._id !== "watched") {
        const step = await feed.next();
        delivered = step.done
          ? expect.fail("the feed ended")
          : step.value.newValue;
      }
      expect(delivered).to.deep.include(Kept(WRITTEN));
    } finally {
      await feed.return?.();
    }
  });
});
