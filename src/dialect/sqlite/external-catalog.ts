import type { RelationKind } from "@antelopejs/interface-database-catalog";

import type { Row } from "../../driver";
import { IsString } from "../../implementations/database/guards";
import { type Sql, ident, param, sql } from "../../statement";
import type {
  CatalogColumn,
  CatalogIndex,
  ExternalCatalogSyntax,
  ReferenceRow,
  RelationAccess,
  RelationRow,
} from "../external";

const KINDS: ReadonlyMap<string, RelationKind> = new Map([
  ["table", "table"],
  ["virtual", "table"],
  ["view", "view"],
]);

/** How `pragma_table_xinfo` marks a generated column, computed as it is read or as it is written. */
const GENERATED = sql`(2, 3)`;

/** A list of names as JSON text, bound as one value. */
function Names(names: readonly string[]): Sql {
  return sql`(SELECT value FROM json_each(${param(JSON.stringify(names))}))`;
}

/** The schemas every connection has, neither of which is the file the module opened. */
const OWN_SCHEMAS = sql`('main', 'temp')`;

/** Every relation of the file but SQLite's own and the tables behind a virtual one, by its name. */
function Relations(filter: Sql): Sql {
  return sql`SELECT t.schema AS rel_schema, t.name AS rel_name, t.type AS rel_type FROM pragma_table_list AS t
    WHERE t.schema NOT IN ${OWN_SCHEMAS} AND t.type IN ('table', 'virtual', 'view') AND t.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND ${filter}
    ORDER BY t.schema, t.name`;
}

/** A table as the functions of SQLite's catalog take it: its name, then its schema's. */
function TableArguments(schema: string, table: string): Sql {
  return sql`${param(table)}, ${param(schema)}`;
}

function InSchemas(schemas: readonly string[] | undefined): Sql {
  return schemas ? sql`t.schema IN ${Names(schemas)}` : sql`TRUE`;
}

function OptionalText(row: Row, column: string): string | null {
  const cell = row.get(column);
  return cell === null || cell === undefined ? null : String(cell);
}

function Text(row: Row, column: string): string {
  return OptionalText(row, column) ?? "";
}

function Flag(row: Row, column: string): boolean {
  return Number(row.get(column)) === 1;
}

function List(row: Row, column: string): string[] {
  const names: unknown = JSON.parse(OptionalText(row, column) ?? "[]");
  return Array.isArray(names) ? names.filter(IsString) : [];
}

/** SQLite has no accounts: whoever opens the file does anything to its tables, and only reads a view. */
function ParseAccess(row: Row): RelationAccess {
  const writes = Text(row, "rel_type") !== "view";
  return {
    schema: Text(row, "rel_schema"),
    name: Text(row, "rel_name"),
    readable: true,
    someColumns: true,
    insert: writes,
    update: writes,
    delete: writes,
  };
}

function ParseRelation(row: Row): RelationRow {
  return {
    ...ParseAccess(row),
    kind: KINDS.get(Text(row, "rel_type")) ?? "table",
    comment: null,
  };
}

const TYPE_ARGUMENTS = /\s*\(.*$/s;

/** A type SQLite gives an integer's affinity, by the rule it goes by itself. */
const HOLDS_INTEGERS = /int/;

/** A default SQLite reads as a text though it is spelled as a name: `DEFAULT lead` or `DEFAULT "lead"`. */
const NAMED_DEFAULT =
  /^(?:"(?<quoted>.*)"|\[(?<bracketed>.*)\]|`(?<ticked>.*)`|(?!(?:null|true|false|current_\w+)$)(?<bare>[a-z_]\w*))$/is;

/** A column's default as an expression that means the same outside of the table's declaration. */
function DefaultExpression(row: Row): string | null {
  const written = OptionalText(row, "default_value");
  const names = NAMED_DEFAULT.exec(written ?? "")?.groups;
  if (!names) {
    return written;
  }
  const { quoted, bracketed, ticked, bare } = names;
  const text =
    quoted?.replaceAll('""', '"') ??
    ticked?.replaceAll("``", "`") ??
    bracketed ??
    bare;
  return `'${text.replaceAll("'", "''")}'`;
}

function ParseColumn(row: Row): CatalogColumn {
  const native = Text(row, "native").toLowerCase();
  const dataType = native.replace(TYPE_ARGUMENTS, "").trim();
  const defaultExpression = DefaultExpression(row);
  return {
    name: Text(row, "name"),
    native,
    dataType,
    typeSchema: null,
    compared: HOLDS_INTEGERS.test(dataType) ? "integer" : dataType,
    element: null,
    notNull: Flag(row, "not_null"),
    hasDefault: defaultExpression !== null,
    defaultExpression,
    generated: Flag(row, "generated"),
    identity: Flag(row, "is_row_number") ? "by default" : null,
    comment: null,
    enumLabels: null,
    charset: null,
    collation: null,
  };
}

function ParseIndexes(rows: readonly Row[]): CatalogIndex[] {
  return rows.map((row) => ({
    name: Text(row, "name"),
    primary: Flag(row, "is_primary"),
    unique: Flag(row, "is_unique"),
    total: Flag(row, "total"),
    serves: Flag(row, "total"),
    notNull: Flag(row, "not_null"),
    columns: List(row, "column_names"),
  }));
}

function ParseReferences(rows: readonly Row[]): ReferenceRow[] {
  return rows.map((row) => ({
    name: Text(row, "name"),
    fromRelation: Text(row, "from_relation"),
    fromColumns: List(row, "from_columns"),
    toRelation: Text(row, "to_relation"),
    toColumns: List(row, "to_columns"),
  }));
}

/** The columns of a primary key as the table declares it, in key order. */
function PrimaryKey(table: Sql): Sql {
  return sql`(SELECT json_group_array(k.name ORDER BY k.pk) FROM pragma_table_info(${table}) AS k WHERE k.pk > 0)`;
}

/**
 * A lone `INTEGER PRIMARY KEY` names the row's own number, which SQLite gives where an insert does
 * not. It has no index of its own, since the table is stored by it.
 */
function IsRowNumber(table: Sql): Sql {
  return sql`(c.pk = 1 AND upper(c.type) = 'INTEGER' AND (SELECT count(*) FROM pragma_table_info(${table}) AS k WHERE k.pk > 0) = 1)`;
}

/**
 * The indexes of a table and, first, a primary key SQLite keeps no index for. A part over an
 * expression has no column, and a partial index holds some rows only.
 */
function Indexes(schema: string, table: string): Sql {
  const name = TableArguments(schema, table);
  const parts = sql`pragma_index_info(l.name, ${param(schema)}) AS i`;
  const isNotNull = sql`NOT EXISTS (SELECT 1 FROM ${parts} JOIN pragma_table_info(${name}) AS c ON c.name = i.name WHERE c."notnull" = 0 AND NOT ${IsRowNumber(name)})`;
  const isPlain = sql`NOT EXISTS (SELECT 1 FROM ${parts} WHERE i.name IS NULL)`;
  const columns = sql`(SELECT json_group_array(i.name ORDER BY i.seqno) FROM ${parts})`;
  return sql`SELECT 'PRIMARY KEY' AS name, 1 AS is_primary, 1 AS is_unique, 1 AS total, 1 AS not_null, ${PrimaryKey(name)} AS column_names
    WHERE EXISTS (SELECT 1 FROM pragma_table_info(${name}) AS k WHERE k.pk > 0)
      AND NOT EXISTS (SELECT 1 FROM pragma_index_list(${name}) AS l WHERE l.origin = 'pk')
  UNION ALL
  SELECT l.name, l.origin = 'pk', l."unique", l.partial = 0 AND ${isPlain}, ${isNotNull}, ${columns}
    FROM pragma_index_list(${name}) AS l
  ORDER BY 2 DESC, 1`;
}

/** The foreign keys of every table, a target that names no column being the target's primary key. */
function References(schema: string, table: string): Sql {
  const target = sql`json_group_array(COALESCE(f."to", (SELECT k.name FROM pragma_table_info(f."table", t.schema) AS k WHERE k.pk = f.seq + 1)) ORDER BY f.seq)`;
  const name = param(table);
  return sql`SELECT t.name || '_' || group_concat(f."from", '_' ORDER BY f.seq) || '_fkey' AS name,
      t.schema || '.' || t.name AS from_relation, json_group_array(f."from" ORDER BY f.seq) AS from_columns,
      t.schema || '.' || COALESCE(o.name, f."table") AS to_relation, ${target} AS to_columns
    FROM pragma_table_list AS t
    JOIN pragma_foreign_key_list(t.name, t.schema) AS f
    LEFT JOIN pragma_table_list AS o ON o.schema = t.schema AND o.name = f."table" COLLATE NOCASE
    WHERE t.schema = ${param(schema)} AND t.type = 'table' AND (t.name = ${name} OR f."table" = ${name} COLLATE NOCASE)
    GROUP BY t.name, f.id
    ORDER BY t.name, f.id`;
}

const VERSION = sql`sqlite_version()`;

/** Reads the catalog of the file the module attached, whose schema is named after it. */
export const EXTERNAL_CATALOG: ExternalCatalogSyntax = {
  relations: (schemas) => Relations(InSchemas(schemas)),
  namedRelations: (names) =>
    Relations(sql`(t.schema || '.' || t.name) IN ${Names(names)}`),
  parseRelation: ParseRelation,
  access: (schemas) => Relations(InSchemas(schemas)),
  parseAccess: ParseAccess,
  columns: (schema, table) => {
    const name = TableArguments(schema, table);
    return sql`SELECT c.name AS name, c.type AS native, c."notnull" = 1 OR ${IsRowNumber(name)} AS not_null, c.dflt_value AS default_value,
      c.hidden IN ${GENERATED} AS generated, ${IsRowNumber(name)} AS is_row_number
    FROM pragma_table_xinfo(${name}) AS c WHERE c.hidden <> 1 ORDER BY c.cid`;
  },
  parseColumn: ParseColumn,
  indexes: Indexes,
  parseIndexes: ParseIndexes,
  references: References,
  parseReferences: ParseReferences,
  info: () =>
    sql`SELECT ${VERSION} AS version, (SELECT d.file FROM pragma_database_list AS d WHERE d.name NOT IN ${OWN_SCHEMAS}) AS file`,
  parseInfo: (row) => ({
    version: Text(row, "version"),
    database: Text(row, "file"),
    role: "",
  }),
  /** SQLite estimates no number of rows, and counts them off its smallest index. */
  plannedRows: (schema, table) =>
    sql`SELECT count(*) AS counted FROM ${ident(schema)}.${ident(table)}`,
  parsePlannedRows: (rows) => {
    const counted = rows[0]?.get("counted");
    return counted === undefined ? null : Number(counted);
  },
};
