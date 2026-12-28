import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { type Sql, ident, int, join, lit, param, sql } from "../../statement";
import { GetOptions, type Options } from "../../config";
import { DIALECTS } from "../../dialect";
import { WaitForIndexes } from "../../implementations/database/schema";
import {
  AcquireConnection,
  GetDialect,
  Read,
  type Row,
} from "../../connection";
import { ReadOn, Reconnect } from "../tables";

const SCHEMA_ID = "session";

const schema = new Schema<{ items: { _id: string; n?: number } }>(SCHEMA_ID, {
  items: { fields: { n: "number" }, indexes: {} },
});

const Items = () => schema.instance().table("items");

const SESSION = sql`SELECT @@collation_connection AS collation, @@character_set_connection AS charset, @@time_zone AS zone, @@sql_mode AS mode, @@lc_messages AS messages`;

/** The session syntax of the family's engine under test. */
function FamilySession() {
  const { mariadb, mysql } = DIALECTS;
  return (GetDialect().id === mariadb.id ? mariadb : mysql).session;
}

function Only(rows: readonly Row[]): Row {
  expect(rows).to.have.length(1);
  return rows[0];
}

function expectPinned(row: Row) {
  expect(row.get("collation")).to.equal(FamilySession().binaryCollation);
  expect(row.get("charset")).to.equal("utf8mb4");
  expect(row.get("zone")).to.equal("+00:00");
  expect(row.get("messages")).to.equal("en_US");
  const modes = String(row.get("mode")).split(",");
  expect(modes).to.include("STRICT_ALL_TABLES");
  expect(modes).to.include("NO_ZERO_DATE");
  expect(modes).to.not.include("NO_BACKSLASH_ESCAPES");
  expect(modes).to.not.include("ONLY_FULL_GROUP_BY");
  expect(modes).to.not.include("PIPES_AS_CONCAT");
  expect(modes).to.not.include("ANSI_QUOTES");
}

/** A sort buffer smaller than MariaDB's default, which a sort of the pinned length outgrows. */
const SMALL_SORT_BUFFER = 262144;

/** A sort buffer larger than the least the pin keeps, which the pin leaves as it is. */
const LARGE_SORT_BUFFER = 8388608;

/** The most texts one sort reads by in the sort buffer the MariaDB pin keeps. */
const SORT_TEXTS = 8;

/** Two rows that only the last of their texts sets apart, so the sort reads every one. */
function SortedTexts(): Sql {
  const row = (last: string) =>
    JSON.stringify([
      ...Array.from({ length: SORT_TEXTS - 1 }, () => "s"),
      last,
    ]);
  const columns = Array.from({ length: SORT_TEXTS }, (_, text) =>
    ident(`c${text}`),
  );
  const definitions = columns.map(
    (column, text) => sql`${column} LONGTEXT PATH ${lit(`$[${text}]`)}`,
  );
  const last = ident(`c${SORT_TEXTS - 1}`);
  return sql`SELECT ${last} AS value FROM JSON_TABLE(${param(`[${row("b")},${row("a")}]`)}, '$[*]' COLUMNS (${join(definitions, sql`, `)})) AS j ORDER BY ${join(columns, sql`, `)}`;
}

/** Runs the pin again on a held session that starts with `buffer` and the server's `sql_mode`. */
async function Repin(
  held: Awaited<ReturnType<typeof AcquireConnection>>,
  buffer: number,
): Promise<void> {
  await held.write(
    sql`SET SESSION sort_buffer_size = ${int(buffer)}, sql_mode = @@global.sql_mode`,
  );
  await held.apply(FamilySession().pin({}));
}

/** The numbers in each of the two arrays {@link LargeSort} collects, 400 KB of JSON text each. */
const LARGE_ELEMENTS = 100_000;

/** A `GROUP BY` that sorts two JSON arrays of {@link LARGE_ELEMENTS}, each larger than 256 KiB. */
function LargeSort(): Sql {
  const array = (value: string) =>
    sql`JSON_EXTRACT(CONCAT('[', REPEAT(${lit(`${value},`)}, ${int(LARGE_ELEMENTS - 1)}), ${lit(`${value}]`)}), '$')`;
  return sql`SELECT JSON_ARRAYAGG(j) AS value FROM (SELECT 1 AS g, ${array("1.5")} AS j UNION ALL SELECT 1, ${array("2.5")}) AS t GROUP BY g`;
}

/** How many statements of a kind the session of a pool of one has run, by the server's name for the kind. */
async function SentStatements(): Promise<(kind: string) => number> {
  const rows = await Read(sql`SHOW SESSION STATUS LIKE 'Com%'`);
  const counts = new Map(
    rows.map((row) => [row.get("Variable_name"), Number(row.get("Value"))]),
  );
  return (kind) => counts.get(`Com_${kind}`) ?? Number.NaN;
}

async function Value(
  statement: Sql,
  held?: Awaited<ReturnType<typeof AcquireConnection>>,
) {
  return Only(await ReadOn(statement, held)).get("value");
}

describe("a pooled connection", () => {
  it("runs the session pin before its first statement", async () => {
    expectPinned(Only(await Read(SESSION)));
  });

  it("compares bound text in the binary NO PAD collation", async () => {
    expect(await Value(sql`SELECT COLLATION(${param("a")}) AS value`)).to.equal(
      FamilySession().binaryCollation,
    );
    const equal = async (left: string, right: string) =>
      Number(
        await Value(sql`SELECT ${param(left)} = ${param(right)} AS value`),
      );
    expect(await equal("a", "a")).to.equal(1);
    expect(await equal("a", "a ")).to.equal(0);
    expect(await equal("a", "A")).to.equal(0);
  });

  it("binds a value once per occurrence through the prepared protocol", async () => {
    const twice = param(21);
    expect(await Value(sql`SELECT ${twice} + ${twice} AS value`)).to.equal(42);
  });
});

describe("a pooled MySQL connection", () => {
  it("keeps the server's sort buffer", async function () {
    if (GetDialect().id === "mariadb") {
      this.skip();
    }
    const same = await Value(
      sql`SELECT @@session.sort_buffer_size = @@global.sort_buffer_size AS value`,
    );
    expect(Number(same)).to.equal(1);
  });
});

describe("an owned update on a pool of one", () => {
  let options: Options;
  let one: Options;

  before(async () => {
    options = GetOptions();
    one = { ...options, pool: { ...options.pool, connectionLimit: 1 } };
    await Reconnect(one);
    await Items().insert({ _id: "a", n: 0 }).run();
    await WaitForIndexes(SCHEMA_ID);
  });

  after(() => Reconnect(options));

  it("sends its isolation level beside its statement, and a transaction on MariaDB, whose warnings fail it later", async () => {
    const before = await SentStatements();
    expect(await Items().get("a").update({ n: 1 }).run()).to.equal(1);
    const after = await SentStatements();
    const sent = ["set_option", "begin", "commit", "rollback"].map(
      (kind) => after(kind) - before(kind),
    );
    expect(sent).to.deep.equal(
      GetDialect().id === "mariadb" ? [1, 1, 1, 0] : [1, 0, 0, 0],
    );
  });

  it("is committed on a session that opened with autocommit off", async () => {
    const held = await AcquireConnection();
    try {
      await held.apply(sql`SET SESSION autocommit = 0`);
      await held.apply(FamilySession().pin({}));
    } finally {
      held.release();
    }
    await Items().get("a").update({ n: 2 }).run();
    await Reconnect(one);
    expect(await Items().get("a").run()).to.deep.equal({ _id: "a", n: 2 });
  });
});

describe("a held connection", () => {
  it("is pinned as a pooled one is, and keeps its pin across checkouts", async () => {
    for (let checkout = 0; checkout < 2; checkout += 1) {
      const held = await AcquireConnection();
      try {
        expectPinned(Only(await held.read(SESSION)));
      } finally {
        held.release();
      }
    }
  });

  it("pins a session that starts in strict mode", async () => {
    const held = await AcquireConnection();
    try {
      await held.write(sql`SET SESSION sql_mode = 'STRICT_ALL_TABLES'`);
      await held.apply(FamilySession().pin({}));
      expectPinned(Only(await held.read(SESSION)));
    } finally {
      held.release();
    }
  });

  it("sorts by eight texts after its pin, from a small sort buffer", async () => {
    const held = await AcquireConnection();
    try {
      await Repin(held, SMALL_SORT_BUFFER);
      const rows = await held.read(SortedTexts());
      expect(rows.map((row) => row.get("value"))).to.deep.equal(["a", "b"]);
    } finally {
      held.release();
    }
  });

  it("keeps a sort buffer larger than its pin's least", async () => {
    const held = await AcquireConnection();
    try {
      await Repin(held, LARGE_SORT_BUFFER);
      const buffer = await held.read(sql`SELECT @@sort_buffer_size AS value`);
      expect(Number(Only(buffer).get("value"))).to.equal(LARGE_SORT_BUFFER);
    } finally {
      held.release();
    }
  });
  it("answers a sort whose row outgrows its sort buffer on MySQL, and keeps that buffer after", async function () {
    if (GetDialect().id === "mariadb") {
      this.skip();
    }
    const held = await AcquireConnection();
    try {
      await held.write(
        sql`SET SESSION sort_buffer_size = ${int(SMALL_SORT_BUFFER)}`,
      );
      const collected: unknown = JSON.parse(
        String(await Value(LargeSort(), held)),
      );
      expect(collected).to.have.deep.members([
        Array.from({ length: LARGE_ELEMENTS }, () => 1.5),
        Array.from({ length: LARGE_ELEMENTS }, () => 2.5),
      ]);
      const buffer = await held.read(sql`SELECT @@sort_buffer_size AS value`);
      expect(Number(Only(buffer).get("value"))).to.equal(SMALL_SORT_BUFFER);
    } finally {
      held.release();
    }
  });
});
