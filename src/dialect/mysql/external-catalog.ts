import type { RelationKind } from "@antelopejs/interface-database-catalog";

import type { Row } from "../../connection";
import { type Sql, ident, join, param, sql } from "../../statement";
import type {
  CatalogColumn,
  CatalogIndex,
  ExternalCatalogSyntax,
  NamedRelation,
  ReferenceRow,
  RelationAccess,
  RelationRow,
} from "../external";
import type { Flavour } from "./flavour";

const VIEW = "VIEW";
const INNODB = "InnoDB";
const PARTITIONED = "partitioned";
const PRIMARY = "PRIMARY";
const VISIBLE = "YES";
const FULLTEXT = "FULLTEXT";
const NULLABLE = "YES";
const DEFAULT_GENERATED = "DEFAULT_GENERATED";
const GENERATED = /\b(VIRTUAL|STORED) GENERATED\b/i;
const AUTO_INCREMENT = /\bauto_increment\b/i;
const ENUM_LABEL = /'((?:[^']|'')*)'/g;
const ENUM_ESCAPE = /''|\\[\\nr0]/g;
/** What each escape of an enum's label in `COLUMN_TYPE` stands for. */
const ENUM_ESCAPED: ReadonlyMap<string, string> = new Map([
  ["''", "'"],
  ["\\\\", "\\"],
  ["\\n", "\n"],
  ["\\r", "\r"],
  ["\\0", "\0"],
]);
const USER_SEPARATOR = "@";
const PROBED_TABLE = "antelopejs_probe";

const SYSTEM_SCHEMAS = sql`('mysql', 'information_schema', 'performance_schema', 'sys')`;

/**
 * What the account may do with each relation's columns, one row per relation the filter keeps:
 * whether it holds SELECT on every column and on some column, and INSERT and UPDATE on every
 * column. `information_schema.COLUMNS.PRIVILEGES` is the server's own reckoning for the session:
 * it counts global, schema, table and column grants, those of every enabled role and of the roles
 * they hold, and never spells the account's name. It lists only the columns the account holds some
 * privilege on. One grouped read, filtered as the relations are, so MariaDB scans only the listed
 * schemas once rather than every schema once per relation. Names are grouped and matched as bytes:
 * MariaDB's catalog compares them without regard to case, which would merge `t` with `T`.
 */
function ColumnPrivileges(filter: Sql): Sql {
  return sql`SELECT CAST(c.TABLE_SCHEMA AS BINARY) AS col_schema, CAST(c.TABLE_NAME AS BINARY) AS col_table,
      MIN(FIND_IN_SET('select', c.PRIVILEGES) > 0) AS every_select, MAX(FIND_IN_SET('select', c.PRIVILEGES) > 0) AS some_select,
      MIN(FIND_IN_SET('insert', c.PRIVILEGES) > 0) AS every_insert, MIN(FIND_IN_SET('update', c.PRIVILEGES) > 0) AS every_update
    FROM information_schema.COLUMNS c
    WHERE c.TABLE_SCHEMA NOT IN ${SYSTEM_SCHEMAS} AND ${filter}
    GROUP BY col_schema, col_table`;
}

/** The columns of a relation's name and of what the account may do with it, as {@link ParseAccess} reads them. */
const ACCESS = sql`t.TABLE_SCHEMA AS rel_schema, t.TABLE_NAME AS rel_name,
    p.every_select AS can_select, p.some_select AS some_columns, p.every_insert AS can_insert, p.every_update AS can_update`;

/** `columns` of each relation `filter` keeps, given the alias it reads a relation's `TABLE_SCHEMA` and `TABLE_NAME` from. */
function Listing(columns: Sql, filter: (table: Sql) => Sql): Sql {
  return sql`SELECT ${columns}
    FROM information_schema.TABLES t
    LEFT JOIN (${ColumnPrivileges(filter(sql`c`))}) p ON p.col_schema = CAST(t.TABLE_SCHEMA AS BINARY) AND p.col_table = CAST(t.TABLE_NAME AS BINARY)
    WHERE t.TABLE_TYPE IN ('BASE TABLE', 'SYSTEM VERSIONED', 'VIEW') AND t.TABLE_SCHEMA NOT IN ${SYSTEM_SCHEMAS} AND ${filter(sql`t`)}
    ORDER BY t.TABLE_SCHEMA, t.TABLE_NAME`;
}

/** The relations `filter` keeps, with their kind, row estimate, comment and storage engine. */
function Relations(filter: (table: Sql) => Sql): Sql {
  return Listing(
    sql`${ACCESS}, t.TABLE_TYPE AS rel_type, t.CREATE_OPTIONS AS rel_options, t.TABLE_ROWS AS rel_rows,
    t.TABLE_COMMENT AS rel_comment, t.ENGINE AS rel_engine`,
    filter,
  );
}

function InSchemas(schemas: readonly string[] | undefined) {
  return (table: Sql) =>
    schemas ? sql`${table}.TABLE_SCHEMA IN ${List(schemas)}` : sql`TRUE`;
}

function List(values: readonly string[]): Sql {
  return values.length === 0
    ? sql`(NULL)`
    : sql`(${join(values.map(param), sql`, `)})`;
}

/**
 * The relations as a filter on the schema and the table a catalog row names, and the place in the
 * list of the one it names. The catalog's own comparison, which picks the rows, may take two names
 * for one that differ by case or by an accent, and it crosses the schemas with the tables: a row of
 * a relation that is not in the list, told by the bytes of its name, is at place -1. No name holds
 * the NUL between its two parts.
 */
function Named(relations: readonly NamedRelation[]) {
  const schemas = List([...new Set(relations.map(({ schema }) => schema))]);
  const tables = List([...new Set(relations.map(({ name }) => name))]);
  const names = join(
    relations.map(({ schema, name }) => param(`${schema}\0${name}`)),
    sql`, `,
  );
  return {
    holds: (schema: Sql, table: Sql) =>
      sql`${schema} IN ${schemas} AND ${table} IN ${tables}`,
    place: (schema: Sql, table: Sql) =>
      sql`FIELD(CAST(CONCAT(${schema}, CHAR(0), ${table}) AS BINARY), ${names}) - 1`,
  };
}

const TABLE = [sql`TABLE_SCHEMA`, sql`TABLE_NAME`] as const;
const REFERENCED = [
  sql`REFERENCED_TABLE_SCHEMA`,
  sql`REFERENCED_TABLE_NAME`,
] as const;

/** The foreign keys out of each relation, then those into it from another, a row per column of a key. */
function References(relations: readonly NamedRelation[]): Sql {
  const { holds, place } = Named(relations);
  const from = place(...TABLE);
  const to = place(...REFERENCED);
  const row = sql`CONSTRAINT_NAME AS name, TABLE_SCHEMA AS from_schema, TABLE_NAME AS from_table, COLUMN_NAME AS from_column,
      REFERENCED_TABLE_SCHEMA AS to_schema, REFERENCED_TABLE_NAME AS to_table, REFERENCED_COLUMN_NAME AS to_column, ORDINAL_POSITION AS position
      FROM information_schema.KEY_COLUMN_USAGE WHERE REFERENCED_TABLE_NAME IS NOT NULL`;
  return sql`SELECT ${from} AS place, ${row} AND ${holds(...TABLE)}
      UNION ALL SELECT ${to} AS place, ${row} AND ${holds(...REFERENCED)} AND ${to} <> ${from}
      ORDER BY place, name, from_schema, from_table, position`;
}

/** A catalog cell as text: the server answers some `information_schema` columns as binary strings. */
function Text(row: Row, column: string): string {
  const cell = row.get(column);
  if (cell === null || cell === undefined) {
    return "";
  }
  return Buffer.isBuffer(cell) ? cell.toString("utf8") : String(cell);
}

function OptionalText(row: Row, column: string): string | null {
  const cell = row.get(column);
  return cell === null || cell === undefined ? null : Text(row, column);
}

function Flag(row: Row, column: string): boolean {
  return Number(row.get(column)) === 1;
}

function KindOf(row: Row): RelationKind {
  if (Text(row, "rel_type") === VIEW) {
    return "view";
  }
  return Text(row, "rel_options").includes(PARTITIONED)
    ? "partitioned"
    : "table";
}

function CommentOf(row: Row, kind: RelationKind): string | null {
  const comment = Text(row, "rel_comment");
  return comment === "" || (kind === "view" && comment === VIEW)
    ? null
    : comment;
}

function ParseAccess(row: Row): RelationAccess {
  return {
    schema: Text(row, "rel_schema"),
    name: Text(row, "rel_name"),
    readable: Flag(row, "can_select"),
    someColumns: Flag(row, "some_columns"),
    insert: Flag(row, "can_insert"),
    update: Flag(row, "can_update"),
  };
}

function ParseRelation(row: Row): RelationRow {
  const kind = KindOf(row);
  const rows = row.get("rel_rows");
  return {
    ...ParseAccess(row),
    kind,
    counted:
      kind === "view" || rows === null || rows === undefined
        ? undefined
        : { rows: Number(rows), source: "statistics" },
    comment: CommentOf(row, kind),
    insertsTogether: Text(row, "rel_engine") === INNODB,
  };
}

/** An enum's labels from its column type, `enum('a','it''s')`, in their declared order. */
function EnumLabels(native: string, dataType: string): string[] | null {
  if (dataType !== "enum") {
    return null;
  }
  return [...native.matchAll(ENUM_LABEL)].map((match) =>
    match[1].replaceAll(
      ENUM_ESCAPE,
      (escape) => ENUM_ESCAPED.get(escape) ?? escape,
    ),
  );
}

/**
 * A column as the catalog describes it. `native` is `COLUMN_TYPE` as the server spells it, its
 * keywords in lower case and an enum's labels in their own.
 */
function ParseColumn(row: Row): CatalogColumn {
  const native = Text(row, "native");
  const dataType = Text(row, "data_type").toLowerCase();
  const extra = Text(row, "extra");
  const fallback = OptionalText(row, "default_value");
  const expression = extra.includes(DEFAULT_GENERATED);
  const comment = Text(row, "comment");
  return {
    name: Text(row, "name"),
    native,
    dataType,
    typeSchema: null,
    compared: native,
    element: null,
    notNull: Text(row, "nullable") !== NULLABLE,
    hasDefault: fallback !== null,
    defaultExpression: expression ? fallback : null,
    generated: GENERATED.test(extra),
    identity: AUTO_INCREMENT.test(extra) ? "by default" : null,
    comment: comment === "" ? null : comment,
    enumLabels: EnumLabels(native, dataType),
    charset: OptionalText(row, "charset"),
    collation: OptionalText(row, "collation_name"),
  };
}

interface IndexParts {
  name: string;
  unique: boolean;
  total: boolean;
  notNull: boolean;
  serves: boolean;
  columns: (string | null)[];
}

/** Folds one row per key part into one index each, keeping the parts in key order. */
function ParseIndexes(rows: readonly Row[]): CatalogIndex[] {
  const byName = new Map<string, IndexParts>();
  for (const row of rows) {
    const name = Text(row, "name");
    const column = OptionalText(row, "column_name");
    const visible = Text(row, "visible") === VISIBLE;
    const whole = column !== null && row.get("sub_part") === null && visible;
    const index = byName.get(name) ?? {
      name,
      unique: Number(row.get("non_unique")) === 0,
      total: true,
      notNull: true,
      serves: visible && Text(row, "type") !== FULLTEXT,
      columns: [],
    };
    index.total &&= whole;
    index.notNull &&= Text(row, "nullable") !== NULLABLE;
    index.columns.push(column);
    byName.set(name, index);
  }
  return [...byName.values()].map((index) => ({
    name: index.name,
    primary: index.name === PRIMARY,
    unique: index.unique,
    total: index.total,
    notNull: index.notNull,
    serves: index.serves && index.columns.every((column) => column !== null),
    columns: index.columns.every((column) => column !== null)
      ? index.columns.filter((column) => column !== null)
      : [],
  }));
}

interface ReferenceParts {
  name: string;
  fromRelation: string;
  fromColumns: string[];
  toRelation: string;
  toColumns: string[];
}

function ParseReferences(rows: readonly Row[]): ReferenceRow[] {
  const byName = new Map<string, ReferenceParts>();
  for (const row of rows) {
    const fromRelation = `${Text(row, "from_schema")}.${Text(row, "from_table")}`;
    const name = Text(row, "name");
    const id = `${fromRelation}.${name}`;
    const reference = byName.get(id) ?? {
      name,
      fromRelation,
      fromColumns: [],
      toRelation: `${Text(row, "to_schema")}.${Text(row, "to_table")}`,
      toColumns: [],
    };
    reference.fromColumns.push(Text(row, "from_column"));
    reference.toColumns.push(Text(row, "to_column"));
    byName.set(id, reference);
  }
  return [...byName.values()];
}

/** `user@host` is the account; its user is what came before the last `@`. */
function UserOf(account: string): string {
  const at = account.lastIndexOf(USER_SEPARATOR);
  return at < 0 ? account : account.slice(0, at);
}

const PERCENT = 100;
/** The `id` a traditional plan gives the steps of the outermost `SELECT`. */
const OUTERMOST = 1;

/**
 * Rows each step of the outermost `SELECT` reads times the share it keeps, multiplied over its join.
 * The steps of a derived table, a union or a subquery fill what one of those reads, so they add none.
 */
function ParsePlannedRows(rows: readonly Row[]): number | null {
  if (rows.length === 0) {
    return null;
  }
  const joined = rows.filter((row) => Number(row.get("id")) === OUTERMOST);
  return joined.reduce((product, row) => {
    const read = Number(row.get("rows") ?? 0);
    const kept = Number(row.get("filtered") ?? PERCENT) / PERCENT;
    return product * read * kept;
  }, 1);
}

export function ExternalCatalogOf(flavour: Flavour): ExternalCatalogSyntax {
  return {
    relations: (schemas) => Relations(InSchemas(schemas)),
    namedRelations: (names) =>
      Relations(
        (table) =>
          sql`CONCAT(${table}.TABLE_SCHEMA, '.', ${table}.TABLE_NAME) IN ${List(names)}`,
      ),
    parseRelation: ParseRelation,
    access: (schemas) => Listing(ACCESS, InSchemas(schemas)),
    parseAccess: ParseAccess,
    columns: (relations) => {
      const { holds, place } = Named(relations);
      return sql`SELECT ${place(...TABLE)} AS place, COLUMN_NAME AS name, COLUMN_TYPE AS native, DATA_TYPE AS data_type, IS_NULLABLE AS nullable,
      ${flavour.columnDefault.value} AS default_value, ${flavour.columnDefault.extra} AS extra, COLUMN_COMMENT AS comment,
      CHARACTER_SET_NAME AS charset, COLLATION_NAME AS collation_name
      FROM information_schema.COLUMNS WHERE ${holds(...TABLE)}
      ORDER BY place, ORDINAL_POSITION`;
    },
    parseColumn: ParseColumn,
    jsonColumns: flavour.jsonColumns,
    indexes: (relations) => {
      const { holds, place } = Named(relations);
      const isListed = holds(...TABLE);
      return sql`SELECT ${place(...TABLE)} AS place, INDEX_NAME AS name, NON_UNIQUE AS non_unique, COLUMN_NAME AS column_name, SUB_PART AS sub_part,
      ${flavour.indexVisible} AS visible, NULLABLE AS nullable, INDEX_TYPE AS type
      FROM information_schema.STATISTICS WHERE ${isListed} AND ${flavour.indexPart(isListed)}
      ORDER BY place, INDEX_NAME, SEQ_IN_INDEX`;
    },
    parseIndexes: ParseIndexes,
    references: References,
    parseReferences: ParseReferences,
    info: () =>
      sql`SELECT VERSION() AS version, DATABASE() AS current_database, CURRENT_USER() AS account`,
    parseInfo: (row) => ({
      version: Text(row, "version"),
      database: Text(row, "current_database"),
      role: UserOf(Text(row, "account")),
    }),
    prepared: {
      selection: (schema, table) =>
        sql`SELECT * FROM ${ident(schema)}.${ident(table)}`,
      deletion: (schema, table) =>
        sql`DELETE FROM ${ident(schema)}.${ident(table)}`,
      creation: (schema) =>
        sql`CREATE TABLE ${ident(schema)}.${ident(PROBED_TABLE)} (id INT)`,
    },
    plannedRows: (schema, table) =>
      sql`EXPLAIN FORMAT=TRADITIONAL SELECT * FROM ${ident(schema)}.${ident(table)}`,
    parsePlannedRows: ParsePlannedRows,
  };
}
