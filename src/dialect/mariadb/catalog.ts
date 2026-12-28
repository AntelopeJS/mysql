import type { CatalogType, Flavour } from "../mysql";
import { type Sql, ident, lit, sql } from "../../statement";
import type { Row } from "../../connection";

/**
 * MariaDB's `COLUMN_DEFAULT` quotes a literal, spells a nullable column's default `NULL` as text and
 * leaves an expression bare; MySQL's leaves a literal bare and marks an expression in `EXTRA`.
 */
const DEFAULT_IS_NULL = sql`(COLUMN_DEFAULT IS NULL OR COLUMN_DEFAULT = 'NULL')`;
const DEFAULT_IS_QUOTED = sql`(LEFT(COLUMN_DEFAULT, 1) = ${lit("'")})`;
const LITERAL_DEFAULT = lit("^([-+]?[0-9.]+(e[-+]?[0-9]+)?|[bx]'.*')$");
const DEFAULT_IS_EXPRESSION = sql`NOT (${DEFAULT_IS_NULL} OR ${DEFAULT_IS_QUOTED} OR COLUMN_DEFAULT REGEXP ${LITERAL_DEFAULT})`;

/**
 * A JSON column reads as the JSON type it was created with, collation included. MariaDB reports one
 * as `longtext` with a `json_valid` check, which is all that tells it from a text column. The checks
 * are read once for all the tables, where a subquery would read them again for each column. Two
 * tables may differ by case alone, which the catalog's own comparison would not tell apart.
 */
function TypeOf(column: Sql, isListed: Sql): CatalogType {
  const name = sql`${column}.COLUMN_NAME`;
  const check = sql`CONCAT('json_valid(\`', REPLACE(${name}, '\`', '\`\`'), '\`)')`;
  return {
    value: sql`IF(k.CHECK_CLAUSE IS NULL, ${column}.COLUMN_TYPE, CONCAT('json collate ', ${column}.COLLATION_NAME))`,
    join: sql`LEFT JOIN (SELECT DISTINCT CAST(TABLE_NAME AS BINARY) AS table_name, CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND ${isListed}) AS k ON k.table_name = CAST(${column}.TABLE_NAME AS BINARY) AND k.CHECK_CLAUSE = ${check}`,
  };
}

const CREATE_TABLE = "Create Table";
/** A column's own definition line whose check validates that same column as JSON. */
const JSON_CHECK = /^\s*`((?:[^`]|``)+)` [^\n]*CHECK \(json_valid\(`\1`\)\)/gm;

/**
 * The columns a relation's definition checks as JSON. `SHOW CREATE TABLE` answers any account that
 * holds a privilege on the relation, where `information_schema.CHECK_CONSTRAINTS` answers only one
 * granted the whole schema. A column whose generation expression calls `json_valid` on another is
 * not one of them.
 */
function JsonChecked(rows: readonly Row[]): ReadonlySet<string> {
  const definition = rows
    .map((row) => {
      const cell = row.get(CREATE_TABLE);
      return Buffer.isBuffer(cell) ? cell.toString("utf8") : String(cell);
    })
    .join("\n");
  return new Set(
    [...definition.matchAll(JSON_CHECK)].map((match) =>
      match[1].replaceAll("``", "`"),
    ),
  );
}

const PLACED_COLUMN = sql`CAST(TABLE_SCHEMA AS BINARY), CAST(TABLE_NAME AS BINARY), COLUMN_NAME`;

/**
 * A system-versioned table that names its period's columns has the one that ends the period as the
 * last part of each unique key, which MariaDB adds itself. Every current row holds the same end, so
 * the columns before it are the key.
 */
function IndexPart(isListed: Sql): Sql {
  return sql`(NON_UNIQUE = 1 OR (${PLACED_COLUMN}) NOT IN (SELECT ${PLACED_COLUMN} FROM information_schema.COLUMNS WHERE ${isListed} AND GENERATION_EXPRESSION = 'ROW END'))`;
}

/** How MariaDB's catalog answers what a column holds, defaults to and how its indexes show. */
export const CATALOG: Pick<
  Flavour,
  "columnDefault" | "indexVisible" | "indexPart" | "jsonColumns" | "catalogType"
> = {
  columnDefault: {
    value: sql`(CASE WHEN ${DEFAULT_IS_NULL} THEN NULL WHEN ${DEFAULT_IS_QUOTED} THEN REPLACE(SUBSTRING(COLUMN_DEFAULT, 2, CHAR_LENGTH(COLUMN_DEFAULT) - 2), ${lit("''")}, ${lit("'")}) ELSE COLUMN_DEFAULT END)`,
    extra: sql`CONCAT(EXTRA, IF(${DEFAULT_IS_EXPRESSION}, ' DEFAULT_GENERATED', ''))`,
  },
  indexVisible: sql`IF(IGNORED = 'YES', 'NO', 'YES')`,
  indexPart: IndexPart,
  jsonColumns: {
    atOnce: 1,
    read: ([{ schema, name }]) =>
      sql`SHOW CREATE TABLE ${ident(schema)}.${ident(name)}`,
    parse: JsonChecked,
  },
  catalogType: TypeOf,
};
