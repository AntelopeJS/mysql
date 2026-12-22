import { type Sql, ident, join, param, sql } from "../statement";
import { ExternalWriteError } from "../implementations/database/external-errors";
import { NativeSql, OnPostgres } from "../test/native-sql";
import { Native, NativeWrite } from "./sales";

export async function Failure(work: () => Promise<void>): Promise<Error> {
  try {
    await work();
  } catch (err) {
    if (err instanceof Error) {
      return err;
    }
    throw err;
  }
  throw new Error("the write was expected to fail");
}

/** {@link Failure} for a write the database refused, which the adapter reports as a typed error. */
export async function WriteFailure(
  work: () => Promise<void>,
): Promise<ExternalWriteError> {
  const failure = await Failure(work);
  if (failure instanceof ExternalWriteError) {
    return failure;
  }
  throw failure;
}

export function Rows(table: string): Sql {
  return sql`${ident("sales")}.${ident(table)}`;
}

export async function Reset(): Promise<void> {
  for (const table of [
    "w_items",
    "w_accounts",
    "w_serial",
    "w_lines",
    "w_events",
    "w_big",
  ]) {
    await NativeWrite(sql`DELETE FROM ${Rows(table)}`);
  }
}

/** The stored text of a row's columns, as the database's own rendering shows them. */
export async function Stored(id: string) {
  const stored = join(
    ["big", "rating", "seen", "at", "raw", "tags"].map((name) => {
      const column = ident(name);
      return sql`${NativeSql().text(column)} AS ${column}`;
    }),
    sql`, `,
  );
  const [row] = await Native(
    sql`SELECT ${stored}, code, upper_code FROM sales.w_accounts WHERE id = ${param(id)}`,
  );
  return row;
}

/** Seeds a row no lossy read can spell: on PostgreSQL its `json` even names a key twice. */
export async function Seeded(code: string): Promise<string> {
  const documents = OnPostgres()
    ? sql`'{"k":1,"k":2}', ARRAY['a']`
    : sql`'{"k": 1}', '["a"]'`;
  await NativeWrite(
    sql`INSERT INTO sales.w_accounts (code, big, rating, seen, at, raw, tags)
     VALUES (${param(code)}, 9007199254740993, 0.1, '2026-01-01 10:00:00.123456', '2026-01-01 10:00:00.123456', ${documents})`,
  );
  const [row] = await Native(
    sql`SELECT ${NativeSql().text(sql`id`)} AS id FROM sales.w_accounts WHERE code = ${param(code)}`,
  );
  return String(row.id);
}
