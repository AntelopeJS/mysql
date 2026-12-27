import type { TableName } from "../names";
import { type Sql, ident, param, sql } from "../../statement";

/**
 * The comments of the module's tables and of their columns, which SQLite's catalog has no place for.
 * A table's own is under the empty column name.
 */
const MARKS = ident("__antelope_marks");
const TABLE = ident("table_name");
const COLUMN = ident("column_name");
const MARK = ident("mark");
const KEY = sql`${TABLE}, ${COLUMN}`;
const OF_TABLE = sql`''`;

/** Names compare without case, as SQLite compares them. */
export const CREATE_MARKS = sql`CREATE TABLE IF NOT EXISTS ${MARKS} (${TABLE} text NOT NULL COLLATE NOCASE, ${COLUMN} text NOT NULL COLLATE NOCASE, ${MARK} text NOT NULL, PRIMARY KEY (${KEY})) WITHOUT ROWID`;

/** The mark of a table, or of one of its columns; SQL NULL where it has none. */
export function MarkOf(table: Sql, column: Sql = OF_TABLE): Sql {
  return sql`(SELECT m.${MARK} FROM ${MARKS} AS m WHERE m.${TABLE} = ${table} AND m.${COLUMN} = ${column})`;
}

/** Marks a table, or one of its columns, over the mark it had; an empty one takes it away. */
export function Mark(
  { table }: TableName,
  mark: string,
  column = "",
): readonly Sql[] {
  const named = sql`${param(table)}, ${param(column)}`;
  return [
    mark === ""
      ? sql`DELETE FROM ${MARKS} WHERE (${KEY}) = (${named})`
      : sql`INSERT INTO ${MARKS} (${KEY}, ${MARK}) VALUES (${named}, ${param(mark)}) ON CONFLICT (${KEY}) DO UPDATE SET ${MARK} = excluded.${MARK}`,
  ];
}

/** Forgets what an earlier table of the name was marked with, which was dropped outside the module. */
export function UnmarkAll({ table }: TableName): Sql {
  return sql`DELETE FROM ${MARKS} WHERE ${TABLE} = ${param(table)}`;
}
