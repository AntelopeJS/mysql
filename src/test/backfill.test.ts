import { expect } from "chai";
import type { SchemaDefinition } from "@antelopejs/interface-database/schema";

import { type Sql, sql } from "../statement";
import { AcquireConnection, Read } from "../connection";
import { Schemas } from "../implementations/database/schema";
import { OnPostgres } from "./native-sql";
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

const EMPTY_COLUMNS = ["null", "null", "null", "null", "null", "null"];

/** The day of `typed`, to the microsecond, as the engine formats one. */
function FormattedDay(): Sql {
  return OnPostgres()
    ? sql`to_char(d, 'YYYY-MM-DD"T"HH24:MI:SS.US')`
    : sql`DATE_FORMAT(d, '%Y-%m-%dT%H:%i:%s.%f')`;
}

/**
 * The declared columns as text, and `_extra` as the server prints it: MySQL prints a document's keys
 * by length and then name, MariaDB in the order they were written, so a test reads it parsed.
 */
interface Stored {
  readonly columns: readonly string[];
  readonly extra: string;
}

async function Stored(): Promise<Map<string, Stored>> {
  const rows = await Read(
    sql`SELECT _id, s, n, b, ${FormattedDay()} AS d, o, l, _extra FROM ${StoredTable(SCHEMA_ID)} ORDER BY _id`,
  );
  return new Map(
    rows.map((row) => [
      String(row.get("_id")),
      {
        columns: ["s", "n", "b", "d", "o", "l"].map((column) =>
          String(row.get(column)),
        ),
        extra: String(row.get("_extra")),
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
      columns: [
        "x",
        "1.5",
        "1",
        "2024-01-02T03:04:05.678000",
        '{"k": 1}',
        '["a"]',
      ],
      extra: '{"keep": 1}',
    });
  });

  it("leaves a value its column cannot hold in _extra, and the column empty", () => {
    const mistyped = stored.get("mistyped");
    expect(mistyped?.columns).to.deep.equal(EMPTY_COLUMNS);
    expect(JSON.parse(mistyped?.extra ?? "null")).to.deep.equal({
      b: "true",
      d: "someday",
      n: "7",
      s: 5,
      keep: 2,
    });
  });

  it("leaves an explicit null in _extra, where it still reads as null", () => {
    const nulls = stored.get("nulls");
    expect(nulls?.columns).to.deep.equal(EMPTY_COLUMNS);
    expect(JSON.parse(nulls?.extra ?? "[]")).to.deep.equal({
      b: null,
      d: null,
      l: null,
      n: null,
      o: null,
      s: null,
    });
  });

  it("leaves a date-shaped string that names no day in _extra", () => {
    expect(stored.get("impossible")).to.deep.equal({
      columns: ["null", "null", "null", "null", "null", "null"],
      extra: '{"d": "2024-02-30T00:00:00.000Z"}',
    });
  });
});
