import type { Row } from "../../driver";
import { type Sql, lit, param, sql } from "../../statement";
import type { CatalogSyntax, ObservedIndex, ObservedTable } from "../ddl";
import type { TableName } from "../names";
import { SIGNATURE_PROPERTY } from "./names";

/** The classes `sys.extended_properties` files an index's properties under, and a column's, whose table is its member 0. */
const COLUMN_CLASS = sql`1`;
const INDEX_CLASS = sql`7`;

function Text(row: Row, column: string): string {
  return String(row.get(column) ?? "");
}

function Flag(row: Row, column: string): boolean {
  return Number(row.get(column)) === 1;
}

/**
 * Reads what open transactions have written too. The server keeps no versions of its catalog, so any
 * other read of it waits for the DDL that is open on another table, and two that wait for each other
 * deadlock. What a step is planned from is read again once the table's lock is held.
 */
const DIRTY = sql`WITH (NOLOCK)`;

/**
 * Reads nothing that an open transaction is changing, as if it were not there. What a table is
 * written on the strength of, its unique indexes and its triggers, counts only once committed.
 */
const SETTLED = sql`WITH (READPAST)`;

/**
 * The objects that hold the tables' names, each beside the place of its name in the list. They are
 * found by name, since `OBJECT_ID` waits while another session alters the object. The names are
 * bound as one argument, since the server takes far longer to plan a read of its catalog than to
 * answer it, and so plans the same text once for any number of tables.
 */
function Named(tables: readonly TableName[]): Sql {
  const names = tables.map(({ table }, index) => [index, table]);
  return sql`OPENJSON(${param(JSON.stringify(names))}) WITH (place int '$[0]', name nvarchar(128) '$[1]') AS w JOIN sys.objects AS o ${DIRTY} ON o.name = w.name COLLATE CATALOG_DEFAULT AND o.schema_id = SCHEMA_ID()`;
}

/** The signature the module gave a table, or a column or an index of one. */
function SignatureOf(kind: Sql, table: Sql, member: Sql): Sql {
  return sql`(SELECT CONVERT(nvarchar(4000), p.value) FROM sys.extended_properties AS p ${DIRTY} WHERE p.class = ${kind} AND p.major_id = ${table} AND p.minor_id = ${member} AND p.name = ${lit(SIGNATURE_PROPERTY)})`;
}

/** A type as the module's statements spell it, the collation of a text included. */
const TYPE = sql`LOWER(CONCAT(TYPE_NAME(c.user_type_id), CASE TYPE_NAME(c.system_type_id) WHEN 'nvarchar' THEN CASE c.max_length WHEN -1 THEN '(max)' ELSE CONCAT('(', c.max_length / 2, ')') END WHEN 'datetime2' THEN CONCAT('(', c.scale, ')') END, ' COLLATE ' + c.collation_name))`;

/** The indexes, one row for each column of a key, in key order. */
function ParseIndexes(rows: readonly Row[]): ObservedIndex[] {
  const byName = Map.groupBy(rows, (row) => Text(row, "name"));
  return [...byName].map(([name, columns]) => {
    const [first] = columns;
    return {
      name,
      unique: Flag(first, "is_unique"),
      comment: Text(first, "signature"),
      columns: columns.map((row) => Text(row, "column_name")),
      valid: Flag(first, "valid"),
    };
  });
}

function ParseTable(
  rows: readonly Row[],
  columns: readonly Row[],
  indexes: readonly Row[],
  triggers: readonly Row[],
): ObservedTable | undefined {
  const [table] = rows;
  if (!table) {
    return undefined;
  }
  return {
    kind: Text(table, "kind") === "table" ? "table" : "other",
    comment: Text(table, "signature"),
    columns: columns.map((row) => ({
      name: Text(row, "name"),
      type: Text(row, "type"),
      generated: Flag(row, "generated"),
      comment: Text(row, "signature"),
    })),
    indexes: ParseIndexes(indexes),
    triggers: triggers.map((row) => Text(row, "name")),
  };
}

/** The catalog views of the database, read for the tables of the account's default schema. */
export const CATALOG: CatalogSyntax = {
  readTables: (tables) =>
    sql`SELECT w.place AS place, CASE o.type WHEN 'U' THEN 'table' ELSE 'other' END AS kind, ${SignatureOf(COLUMN_CLASS, sql`o.object_id`, sql`0`)} AS signature FROM ${Named(tables)}`,
  readColumns: (tables) =>
    sql`SELECT w.place AS place, c.name AS name, ${TYPE} AS type, c.is_computed AS generated, ${SignatureOf(COLUMN_CLASS, sql`c.object_id`, sql`c.column_id`)} AS signature FROM ${Named(tables)} JOIN sys.columns AS c ${DIRTY} ON c.object_id = o.object_id ORDER BY w.place, c.column_id`,
  readIndexes: (tables) =>
    sql`SELECT w.place AS place, i.name AS name, i.is_unique AS is_unique, CASE WHEN i.is_disabled = 0 AND i.is_hypothetical = 0 THEN 1 ELSE 0 END AS valid, ${SignatureOf(INDEX_CLASS, sql`i.object_id`, sql`i.index_id`)} AS signature, c.name AS column_name FROM ${Named(tables)} JOIN sys.indexes AS i ${SETTLED} ON i.object_id = o.object_id JOIN sys.index_columns AS k ${DIRTY} ON k.object_id = i.object_id AND k.index_id = i.index_id AND k.key_ordinal > 0 JOIN sys.columns AS c ${DIRTY} ON c.object_id = k.object_id AND c.column_id = k.column_id WHERE i.is_primary_key = 0 AND i.type > 0 ORDER BY w.place, i.name, k.key_ordinal`,
  readTriggers: (tables) =>
    sql`SELECT w.place AS place, t.name AS name FROM ${Named(tables)} JOIN sys.triggers AS t ${SETTLED} ON t.parent_id = o.object_id ORDER BY w.place, t.name`,
  parseTable: ParseTable,
};
