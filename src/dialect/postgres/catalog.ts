import type { Row } from "../../driver";
import { param, sql } from "../../statement";
import type { CatalogSyntax, ObservedTable } from "../ddl";
import type { TableName } from "../names";

const TABLE = "table";

function Text(row: Row, column: string): string {
  return String(row.get(column) ?? "");
}

function Flag(row: Row, column: string): boolean {
  return Number(row.get(column)) === 1;
}

/** The relation's own row, within its schema. */
function Named({ namespace, table }: TableName) {
  return sql`n.nspname = ${param(namespace ?? "")} AND t.relname = ${param(table)}`;
}

function ParseTable(
  rows: readonly Row[],
  columns: readonly Row[],
  indexes: readonly Row[],
): ObservedTable | undefined {
  const [table] = rows;
  if (!table) {
    return undefined;
  }
  return {
    kind: Text(table, "kind") === TABLE ? "table" : "other",
    comment: "",
    columns: columns.map((row) => ({
      name: Text(row, "name"),
      type: Text(row, "type"),
      generated: Flag(row, "generated"),
      comment: Text(row, "comment"),
    })),
    indexes: indexes.map((row) => ({
      name: Text(row, "name"),
      unique: Flag(row, "is_unique"),
      comment: Text(row, "signature"),
      columns: [],
      valid: Flag(row, "valid"),
    })),
    triggers: [],
  };
}

/**
 * `pg_catalog`, which every account reads. A type is spelled as the module's DDL spells it, and an
 * index's columns are left out: the server drops an index with a column it keys on.
 */
export const CATALOG: CatalogSyntax = {
  readTable: (name) =>
    sql`SELECT CASE t.relkind WHEN 'r' THEN 'table' ELSE 'other' END AS kind FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace WHERE ${Named(name)}`,
  readColumns: (name) =>
    sql`SELECT a.attname AS name, CASE a.atttypid WHEN 'timestamptz'::regtype THEN 'timestamptz' ELSE pg_catalog.format_type(a.atttypid, a.atttypmod) END AS type, (a.attgenerated <> '')::int AS generated, pg_catalog.col_description(a.attrelid, a.attnum) AS comment FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class t ON t.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace WHERE ${Named(name)} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
  readIndexes: (name) =>
    sql`SELECT c.relname AS name, i.indisunique::int AS is_unique, i.indisvalid::int AS valid, pg_catalog.obj_description(c.oid, 'pg_class') AS signature FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_class t ON t.oid = i.indrelid JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace WHERE ${Named(name)} AND NOT i.indisprimary ORDER BY c.relname`,
  parseTable: ParseTable,
};
