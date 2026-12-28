import type { Row } from "../../driver";
import { type Sql, int, join, param, sql } from "../../statement";
import type { CatalogSyntax, ObservedTable } from "../ddl";
import type { TableName } from "../names";
import { MarkOf } from "./marks";

function Text(row: Row, column: string): string {
  return String(row.get(column) ?? "");
}

function Flag(row: Row, column: string): boolean {
  return Number(row.get(column)) === 1;
}

/** The names a statement of the module quotes, each as it was before it was quoted. */
function QuotedNames(statement: string): string[] {
  return [...statement.matchAll(/"((?:[^"]|"")*)"/g)].map(([, name]) =>
    name.replaceAll('""', '"'),
  );
}

const SIGNATURE = /\/\* '(.*?)' \*\//s;

/** The signature an index carries as a comment in its own statement, which SQLite keeps as it was written. */
function SignatureIn(statement: string): string {
  const [, encoded = ""] = SIGNATURE.exec(statement) ?? [];
  return decodeURIComponent(encoded.replaceAll("''", "'"));
}

function ParseTable(
  rows: readonly Row[],
  columns: readonly Row[],
  indexes: readonly Row[],
  triggers: readonly Row[],
): ObservedTable | undefined {
  const [table] = rows;
  const [column] = columns;
  if (!table) {
    return undefined;
  }
  return {
    kind: Text(table, "kind") === "table" ? "table" : "other",
    comment: column ? Text(column, "table_comment") : "",
    columns: columns.map((row) => ({
      name: Text(row, "name"),
      type: Text(row, "type").toLowerCase(),
      generated: Flag(row, "generated"),
      comment: Text(row, "comment"),
    })),
    indexes: indexes.map((row) => {
      const statement = Text(row, "statement");
      return {
        name: Text(row, "name"),
        unique: Flag(row, "is_unique"),
        comment: SignatureIn(statement),
        columns: QuotedNames(statement),
        valid: true,
      };
    }),
    triggers: triggers.map((row) => Text(row, "name")),
  };
}

/** The tables' names, each beside its place in the list. */
function Named(tables: readonly TableName[]): Sql {
  const names = tables.map(
    ({ table }, index) => sql`(${int(index)}, ${param(table)})`,
  );
  return sql`(SELECT column1 AS place, column2 AS name FROM (VALUES ${join(names, sql`, `)})) AS w`;
}

/** The entries of one kind that hang off the tables, whose names compare without case. */
function EntriesOf(kind: Sql, tables: readonly TableName[]): Sql {
  return sql`FROM ${Named(tables)} JOIN sqlite_schema AS s ON s.tbl_name = w.name COLLATE NOCASE WHERE s.type = ${kind}`;
}

/**
 * The catalog SQLite keeps in the file. The marks come with the columns, because the module reads
 * whether a table is there before it has made the table of the marks. An index no statement made,
 * as a primary key's, has no `sql`.
 */
export const CATALOG: CatalogSyntax = {
  readTables: (tables) =>
    sql`SELECT w.place AS place, s.type AS kind FROM ${Named(tables)} JOIN sqlite_schema AS s ON s.name = w.name COLLATE NOCASE WHERE s.type IN ('table', 'view')`,
  readColumns: (tables) =>
    sql`SELECT w.place AS place, c.name AS name, c.type AS type, c.hidden > 0 AS generated, ${MarkOf(sql`w.name`, sql`c.name`)} AS comment, ${MarkOf(sql`w.name`)} AS table_comment FROM ${Named(tables)} JOIN pragma_table_xinfo(w.name) AS c ORDER BY w.place, c.cid`,
  readIndexes: (tables) =>
    sql`SELECT w.place AS place, s.name AS name, s.sql AS statement, (SELECT l."unique" FROM pragma_index_list(s.tbl_name) AS l WHERE l.name = s.name) AS is_unique ${EntriesOf(sql`'index'`, tables)} AND s.sql IS NOT NULL ORDER BY w.place, s.name`,
  readTriggers: (tables) =>
    sql`SELECT w.place AS place, s.name AS name ${EntriesOf(sql`'trigger'`, tables)} ORDER BY w.place, s.name`,
  parseTable: ParseTable,
};
