import type { Row } from "../../driver";
import { type Sql, int, join, param, sql } from "../../statement";
import type { CatalogSyntax, ObservedTable } from "../ddl";
import type { TableName } from "../names";

const TABLE = "table";

function Text(row: Row, column: string): string {
  return String(row.get(column) ?? "");
}

function Flag(row: Row, column: string): boolean {
  return Number(row.get(column)) === 1;
}

/** The relations that hold the tables' names, each beside the place of its name in the list. */
function Named(tables: readonly TableName[]): Sql {
  const names = tables.map(
    ({ namespace, table }, index) =>
      sql`(${int(index)}, ${param(namespace ?? "")}::name, ${param(table)}::name)`,
  );
  return sql`(VALUES ${join(names, sql`, `)}) AS w (place, namespace, name) JOIN pg_catalog.pg_namespace n ON n.nspname = w.namespace JOIN pg_catalog.pg_class t ON t.relnamespace = n.oid AND t.relname = w.name`;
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
  readTables: (tables) =>
    sql`SELECT w.place AS place, CASE t.relkind WHEN 'r' THEN 'table' ELSE 'other' END AS kind FROM ${Named(tables)}`,
  readColumns: (tables) =>
    sql`SELECT w.place AS place, a.attname AS name, CASE a.atttypid WHEN 'timestamptz'::regtype THEN 'timestamptz' ELSE pg_catalog.format_type(a.atttypid, a.atttypmod) END AS type, (a.attgenerated <> '')::int AS generated, pg_catalog.col_description(a.attrelid, a.attnum) AS comment FROM ${Named(tables)} JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid WHERE a.attnum > 0 AND NOT a.attisdropped ORDER BY w.place, a.attnum`,
  readIndexes: (tables) =>
    sql`SELECT w.place AS place, c.relname AS name, i.indisunique::int AS is_unique, i.indisvalid::int AS valid, pg_catalog.obj_description(c.oid, 'pg_class') AS signature FROM ${Named(tables)} JOIN pg_catalog.pg_index i ON i.indrelid = t.oid JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid WHERE NOT i.indisprimary ORDER BY w.place, c.relname`,
  parseTable: ParseTable,
};
