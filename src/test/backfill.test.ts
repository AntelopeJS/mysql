import { expect } from "chai";
import type { SchemaDefinition } from "@antelopejs/interface-database/schema";

import { type Sql, sql } from "../statement";
import { AcquireConnection, Read, type Row } from "../connection";
import { IsString } from "../implementations/database/guards";
import { Schemas } from "../implementations/database/schema";
import { PerFamily } from "./native-sql";
import { StoredTable } from "./tables";

const SCHEMA_ID = "backfill_types";

const UNDECLARED: SchemaDefinition = { items: { fields: {}, indexes: {} } };

const DECLARED: SchemaDefinition = {
  items: {
    fields: {
      s: "string",
      n: "number",
      b: "boolean",
      d: "date",
      o: "object",
      l: "string[]",
    },
    indexes: {},
  },
};

/**
 * `typed` holds a value of each declared type; `mistyped` holds values none of the columns can take;
 * `nulls` holds JSON null under every key; `impossible` holds a date-shaped string naming no day.
 */
const ROWS = sql`('typed', '', '{"s": "x", "n": 1.5, "b": true, "d": "2024-01-02T03:04:05.678Z", "o": {"k": 1}, "l": ["a"], "keep": 1}'),
  ('mistyped', '', '{"s": 5, "n": "7", "b": "true", "d": "someday", "keep": 2}'),
  ('nulls', '', '{"s": null, "n": null, "b": null, "d": null, "o": null, "l": null}'),
  ('impossible', '', '{"d": "2024-02-30T00:00:00.000Z"}')`;

const EMPTY = {
  columns: ["null", "null", "null", "null"],
  documents: [null, null],
};

/** The day of `typed`, to the microsecond, as the engine formats one. */
function FormattedDay(): Sql {
  return PerFamily({
    mysql: sql`DATE_FORMAT(d, '%Y-%m-%dT%H:%i:%s.%f')`,
    postgres: sql`to_char(d, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
    sqlite: sql`strftime('%Y-%m-%dT%H:%M:%f000', d / 1000.0, 'unixepoch')`,
    sqlserver: sql`CONVERT(nvarchar(30), CAST(d AS datetime2(6)), 126)`,
  });
}

/**
 * The scalar columns as text, and the JSON ones and `_extra` parsed: MySQL prints a document's keys
 * by length and then name, the other engines in the order they were written, and SQLite with no
 * space between them.
 */
interface Stored {
  readonly columns: readonly string[];
  readonly documents: readonly unknown[];
  readonly extra: unknown;
}

/** Reads the JSON columns of a row, which the client library may have parsed already. */
function JsonOf(row: Row) {
  return (column: string) => {
    const cell = row.get(column);
    const parsed: unknown = IsString(cell) ? JSON.parse(cell) : cell;
    return parsed;
  };
}

async function Stored(): Promise<Map<string, Stored>> {
  const rows = await Read(
    sql`SELECT _id, s, n, b, ${FormattedDay()} AS d, o, l, _extra FROM ${StoredTable(SCHEMA_ID)} ORDER BY _id`,
  );
  return new Map(
    rows.map((row) => [
      String(row.get("_id")),
      {
        columns: ["s", "n", "b", "d"].map((column) => String(row.get(column))),
        documents: ["o", "l"].map(JsonOf(row)),
        extra: JsonOf(row)("_extra"),
      },
    ]),
  );
}

describe("a field declared over values already in _extra", function () {
  this.timeout(30_000);
  let stored: Map<string, Stored>;

  before(async () => {
    const connection = await AcquireConnection();
    try {
      await connection.apply(
        sql`DROP TABLE IF EXISTS ${StoredTable(SCHEMA_ID)}`,
      );
      await Schemas.register(SCHEMA_ID, UNDECLARED);
      await connection.apply(
        sql`INSERT INTO ${StoredTable(SCHEMA_ID)} (_id, _instance, _extra) VALUES ${ROWS}`,
      );
    } finally {
      connection.release();
    }
    await Schemas.register(SCHEMA_ID, DECLARED);
    stored = await Stored();
  });

  after(() => {
    Schemas.unregister(SCHEMA_ID);
  });

  it("moves a value of each declared type into its column and out of _extra", () => {
    expect(stored.get("typed")).to.deep.equal({
      columns: ["x", "1.5", "1", "2024-01-02T03:04:05.678000"],
      documents: [{ k: 1 }, ["a"]],
      extra: { keep: 1 },
    });
  });

  it("leaves a value its column cannot hold in _extra, and the column empty", () => {
    expect(stored.get("mistyped")).to.deep.equal({
      ...EMPTY,
      extra: { b: "true", d: "someday", n: "7", s: 5, keep: 2 },
    });
  });

  it("leaves an explicit null in _extra, where it still reads as null", () => {
    expect(stored.get("nulls")).to.deep.equal({
      ...EMPTY,
      extra: { b: null, d: null, l: null, n: null, o: null, s: null },
    });
  });

  it("leaves a date-shaped string that names no day in _extra", () => {
    expect(stored.get("impossible")).to.deep.equal({
      ...EMPTY,
      extra: { d: "2024-02-30T00:00:00.000Z" },
    });
  });
});
