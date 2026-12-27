import type { Row } from "../../driver";
import { type Sql, param, sql } from "../../statement";
import type { CatalogSyntax, ObservedTable } from "../ddl";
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

/** The entries of one kind that hang off a table, whose name compares without case. */
function EntriesOf(kind: Sql, table: string): Sql {
  return sql`FROM sqlite_schema AS s WHERE s.type = ${kind} AND s.tbl_name = ${param(table)} COLLATE NOCASE`;
}

/**
 * The catalog SQLite keeps in the file. The marks come with the columns, because the module reads
 * whether a table is there before it has made the table of the marks. An index no statement made,
 * as a primary key's, has no `sql`.
 */
export const CATALOG: CatalogSyntax = {
  readTable: ({ table }) =>
    sql`SELECT s.type AS kind FROM sqlite_schema AS s WHERE s.type IN ('table', 'view') AND s.name = ${param(table)} COLLATE NOCASE`,
  readColumns: ({ table }) =>
    sql`SELECT c.name AS name, c.type AS type, c.hidden > 0 AS generated, ${MarkOf(param(table), sql`c.name`)} AS comment, ${MarkOf(param(table))} AS table_comment FROM pragma_table_xinfo(${param(table)}) AS c ORDER BY c.cid`,
  readIndexes: ({ table }) =>
    sql`SELECT s.name AS name, s.sql AS statement, (SELECT l."unique" FROM pragma_index_list(s.tbl_name) AS l WHERE l.name = s.name) AS is_unique ${EntriesOf(sql`'index'`, table)} AND s.sql IS NOT NULL ORDER BY s.name`,
  readTriggers: ({ table }) =>
    sql`SELECT s.name AS name ${EntriesOf(sql`'trigger'`, table)} ORDER BY s.name`,
  parseTable: ParseTable,
};
