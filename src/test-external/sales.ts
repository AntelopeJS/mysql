import { Client } from "pg";
import type { RelationSummary } from "@antelopejs/interface-database-catalog";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { Read, Write } from "../connection";
import type { Sql } from "../statement";
import { NativeSql, OnPostgres, PerFamily } from "../test/native-sql";
import { WaitForSchemaReady } from "../implementations/database/schema";

const SALES = "sales";

/**
 * The fixture declared as a generator writes it from the catalog: native names, every key column a
 * field of its own, and `_id` on each relation that has a key.
 */
const SHARED_DEFINITION: SchemaDefinition = {
  accounts: {
    fields: {
      _id: "string",
      id: "string",
      name: "string",
      email: "string",
      status: "string",
      revenue: "number",
      score: "number",
      created_at: "date",
      signed_on: "date",
      last_seen: "date",
      external_ref: "string",
      active: "boolean",
      big_counter: "string",
      meta: "object",
      tags: "string[]",
    },
    indexes: {},
  },
  contacts: {
    fields: {
      _id: "string",
      contact_id: "string",
      account_id: "string",
      first_name: "string",
      created_at: "date",
    },
    indexes: {},
  },
  order_lines: {
    fields: {
      _id: "string",
      order_id: "number",
      line_no: "number",
      sku: "string",
      qty: "number",
    },
    indexes: {},
  },
  events: {
    fields: { _id: "string", event_ref: "string", at: "date", msg: "string" },
    indexes: {},
  },
  raw_log: { fields: { at: "date", msg: "string" }, indexes: {} },
  flags: {
    fields: { _id: "string", id: "number", ref: "string", n: "number" },
    indexes: {},
  },
  big_accounts: {
    fields: { id: "string", account_name: "string", revenue: "number" },
    indexes: {},
  },
  roundings: {
    fields: {
      _id: "string",
      id: "number",
      big: "number",
      amount: "number",
      ratio: "number",
      at: "date",
    },
    indexes: {},
  },
  daily_signups: { fields: { day: "date", n: "number" }, indexes: {} },
  w_accounts: {
    fields: {
      _id: "string",
      id: "string",
      code: "string",
      email: "string",
      status: "string",
      revenue: "number",
      big: "number",
      rating: "number",
      seen: "date",
      at: "date",
      raw: "object",
      tags: "string[]",
      upper_code: "string",
    },
    indexes: {},
  },
  w_items: {
    fields: {
      _id: "string",
      sku: "string",
      account_id: "string",
      qty: "number",
    },
    indexes: {},
  },
  w_serial: {
    fields: { _id: "string", id: "number", label: "string" },
    indexes: {},
  },
  w_events: {
    fields: { _id: "string", at: "date", msg: "string" },
    indexes: {},
  },
  w_big: {
    fields: { _id: "string", id: "number", label: "string" },
    indexes: {},
  },
  w_defaults: {
    fields: {
      _id: "string",
      id: "number",
      label: "string",
      word: "string",
      memo: "string",
      doc: "object",
      amount: "number",
      day: "date",
      num: "number",
    },
    indexes: {},
  },
  w_lines: {
    fields: {
      _id: "string",
      order_id: "number",
      line_no: "number",
      qty: "number",
    },
    indexes: {},
  },
  w_pairs: {
    fields: { _id: "string", a: "string", b: "number", v: "number" },
    indexes: {},
  },
};

/** The declaration of the client's database on MySQL and MariaDB, with the types only they have. */
const MYSQL_DEFINITION: SchemaDefinition = {
  ...SHARED_DEFINITION,
  w_accounts: {
    fields: { ...SHARED_DEFINITION.w_accounts.fields, perms: "string" },
    indexes: {},
  },
  w_bin_pairs: {
    fields: { _id: "string", a: "string", b: "number", v: "number" },
    indexes: {},
  },
  w_names: {
    fields: {
      _id: "string",
      id: "number",
      name: "string",
      padded: "string",
      legacy: "string",
      narrow: "string",
      color: "string",
      shade: "string",
    },
    indexes: {},
  },
  w_codes: {
    fields: { _id: "string", code: "string", label: "string" },
    indexes: {},
  },
  zero_days: {
    fields: { _id: "string", id: "number", d: "date", dt: "date" },
    indexes: {},
  },
};

/** The tables whose key SQLite keeps in an index of its own rather than as the row's number. */
const INDEXED_KEYS: readonly string[] = ["order_lines", "w_big"];

/** The name the live server gives the index of a table's primary key. */
export function KeyIndex(table: string): string {
  const name = NativeSql().primaryKey(table);
  return PerFamily({
    mysql: name,
    postgres: name,
    sqlite: INDEXED_KEYS.includes(table) ? name : "PRIMARY KEY",
    sqlserver: name,
  });
}

type SalesScalar = string | number | boolean | Date | null;

type SalesValue =
  | SalesScalar
  | SalesScalar[]
  | Record<string, SalesScalar | SalesScalar[]>;

export type SalesRow = { _id?: string } & Record<string, SalesValue>;

export type SalesTables = Record<string, SalesRow>;

let sales: Schema<SalesTables> | undefined;

/** Registers the declaration and waits for it, as a generated module's startup does. */
export async function RegisterSales(): Promise<Schema<SalesTables>> {
  const schema = new Schema<SalesTables>(
    SALES,
    PerFamily({
      mysql: MYSQL_DEFINITION,
      postgres: SHARED_DEFINITION,
      sqlite: SHARED_DEFINITION,
      sqlserver: SHARED_DEFINITION,
    }),
  );
  await WaitForSchemaReady(SALES);
  sales = schema;
  return schema;
}

/** A table of the schema {@link RegisterSales} last registered. */
export function Table(name: string) {
  if (!sales) {
    throw new Error("RegisterSales() has not run yet");
  }
  return sales.instance().table(name);
}

/** The relation named `name` from a `ListRelations` result, throwing if it was not listed. */
export function Named(
  relations: RelationSummary[],
  name: string,
): RelationSummary {
  const found = relations.find((relation) => relation.name === name);
  if (!found) throw new Error(`no relation ${name} was listed`);
  return found;
}

/** Values ordered by their JSON text, so an unordered list compares deterministically. */
export function Sorted(values: readonly unknown[] | undefined): unknown[] {
  return [...(values ?? [])].sort((left, right) =>
    JSON.stringify(left).localeCompare(JSON.stringify(right)),
  );
}

/** A native cell as the server spells it: text, or a number the driver did not stringify. */
export type NativeCell = string | number | null;

/** The rows a native query over the same rows answers, which is what every read is held to. */
export async function Native(
  statement: Sql,
): Promise<Record<string, NativeCell>[]> {
  const rows = await Read(statement);
  return rows.map((row) =>
    Object.fromEntries(
      [...row.entries()].map(([column, cell]) => [
        column,
        Buffer.isBuffer(cell) ? cell.toString("utf8") : cell,
      ]),
    ),
  );
}

/** How long the owner waits for its lock, which nothing else holds. */
const OWNER_LOCK_TIMEOUT_MS = 1000;

/**
 * Runs `body` while PostgreSQL's fixture owner holds `table` in `ACCESS EXCLUSIVE` mode, so every
 * read of it made inside `body` waits. MySQL's `LOCK TABLES` would block the catalog's statements
 * too, and its scan of the table outlasts the timeout the body sets by itself.
 */
export async function WhileLocked<T>(
  table: string,
  body: () => Promise<T>,
): Promise<T> {
  if (!OnPostgres()) {
    return body();
  }
  const owner = new Client({
    connectionString: process.env.SQL_TEST_OWNER_URL,
  });
  await owner.connect();
  try {
    await owner.query("BEGIN");
    await owner.query(`SET LOCAL lock_timeout = ${OWNER_LOCK_TIMEOUT_MS}`);
    await owner.query(`LOCK TABLE sales.${table} IN ACCESS EXCLUSIVE MODE`);
    return await body();
  } finally {
    await owner.query("ROLLBACK");
    await owner.end();
  }
}

/** The first column of the first row of a native query, as a number: a count. */
export async function NativeCount(statement: Sql): Promise<number> {
  const [row] = await Read(statement);
  const [[, count]] = row.entries();
  return Number(count);
}

/** A native statement that writes, answering the rows it matched. */
export function NativeWrite(statement: Sql): Promise<number> {
  return Write(statement);
}
