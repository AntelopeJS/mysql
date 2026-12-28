import type { Row } from "../../connection";
import { type Sql, ident, join, param, sql } from "../../statement";
import type { CatalogSyntax, ObservedColumn, ObservedIndex } from "../ddl";
import type { TableName } from "../names";
import type { Flavour } from "./flavour";

const BASE_TABLE = "BASE TABLE";
/** A column the server computes; `DEFAULT_GENERATED` only marks a default that is an expression. */
const GENERATED = /\b(VIRTUAL|STORED) GENERATED\b/i;

/** A catalog cell as text: the server answers some `information_schema` columns as binary strings. */
function Text(row: Row, column: string): string {
  const cell = row.get(column);
  if (cell === null || cell === undefined) {
    return "";
  }
  return Buffer.isBuffer(cell) ? cell.toString("utf8") : String(cell);
}

function ParseColumn(row: Row): ObservedColumn {
  const extra = Text(row, "extra");
  return {
    name: Text(row, "name"),
    type: Text(row, "type").toLowerCase(),
    generated: GENERATED.test(extra),
    comment: Text(row, "comment"),
    constrained: extra !== "" || Number(row.get("constrained")) === 1,
  };
}

/** Folds one row per key part into one index each, keeping the parts in key order. */
function ParseIndexes(rows: readonly Row[]): ObservedIndex[] {
  const byName = new Map<
    string,
    ObservedIndex & { columns: (string | undefined)[] }
  >();
  for (const row of rows) {
    const name = Text(row, "name");
    const column = row.get("column_name");
    const part = column === null ? undefined : Text(row, "column_name");
    const known = byName.get(name);
    if (known) {
      known.columns.push(part);
      continue;
    }
    byName.set(name, {
      name,
      unique: Number(row.get("non_unique")) === 0,
      comment: Text(row, "comment"),
      columns: [part],
      valid: true,
    });
  }
  return [...byName.values()];
}

const COLUMN = ident("c");
const COMMA = sql`, `;
const OR = sql` OR `;

/** The name of a table as the server tells it from the others: without case where the server folds names. */
function Folded(name: Sql): Sql {
  return sql`IF(@@lower_case_table_names = 0, ${name}, LOWER(${name}))`;
}

/**
 * The place in `tables` of the table a catalog row is about, compared byte for byte. The catalog's own
 * comparison, which picks the rows, may take two names for one that differ by case or by an accent: a
 * row of the one that is not in the list is then at place -1.
 */
function PlaceOf(name: Sql, tables: readonly TableName[]): Sql {
  const names = tables.map(({ table }) => Folded(param(table)));
  return sql`FIELD(CAST(${Folded(name)} AS BINARY), ${join(names, COMMA)}) - 1`;
}

/**
 * Whether a catalog row is about one of `tables`, as the catalog compares names. Each name has a test
 * of its own: MariaDB answers a list whose names it takes for one, such as `zoé` and `zoe`, with the
 * table of the first alone.
 */
function IsAbout(name: Sql, tables: readonly TableName[]): Sql {
  const tests = tables.map(({ table }) => sql`${name} = ${param(table)}`);
  return sql`(${join(tests, OR)})`;
}

const TABLE_NAME = sql`TABLE_NAME`;
const TRIGGER_TABLE = sql`EVENT_OBJECT_TABLE`;

export function CatalogOf(flavour: Flavour): CatalogSyntax {
  return {
    readDatabase: () => sql`SELECT DATABASE() AS name`,
    readTables: (tables) =>
      sql`SELECT ${PlaceOf(TABLE_NAME, tables)} AS place, TABLE_TYPE AS kind, TABLE_COMMENT AS comment FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND ${IsAbout(TABLE_NAME, tables)}`,
    readColumns: (tables) => {
      const type = flavour.catalogType(COLUMN, IsAbout(TABLE_NAME, tables));
      return sql`SELECT ${PlaceOf(sql`${COLUMN}.TABLE_NAME`, tables)} AS place, ${COLUMN}.COLUMN_NAME AS name, ${type.value} AS type, ${COLUMN}.EXTRA AS extra, ${COLUMN}.COLUMN_COMMENT AS comment, ${COLUMN}.IS_NULLABLE = 'NO' OR COALESCE(${COLUMN}.COLUMN_DEFAULT, 'NULL') <> 'NULL' AS constrained FROM information_schema.COLUMNS AS ${COLUMN} ${type.join} WHERE ${COLUMN}.TABLE_SCHEMA = DATABASE() AND ${IsAbout(sql`${COLUMN}.TABLE_NAME`, tables)} ORDER BY place, ${COLUMN}.ORDINAL_POSITION`;
    },
    readIndexes: (tables) =>
      sql`SELECT ${PlaceOf(TABLE_NAME, tables)} AS place, INDEX_NAME AS name, NON_UNIQUE AS non_unique, INDEX_COMMENT AS comment, COLUMN_NAME AS column_name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND ${IsAbout(TABLE_NAME, tables)} AND INDEX_NAME <> 'PRIMARY' ORDER BY place, INDEX_NAME, SEQ_IN_INDEX`,
    readTriggers: (tables) =>
      sql`SELECT ${PlaceOf(TRIGGER_TABLE, tables)} AS place, TRIGGER_NAME AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND ${IsAbout(TRIGGER_TABLE, tables)} ORDER BY place, TRIGGER_NAME`,
    parseTable: ([table], columns, indexes, triggers) => {
      if (!table) {
        return undefined;
      }
      return {
        kind: Text(table, "kind") === BASE_TABLE ? "table" : "other",
        comment: Text(table, "comment"),
        columns: columns.map(ParseColumn),
        indexes: ParseIndexes(indexes),
        triggers: triggers.map((row) => Text(row, "name")),
      };
    },
  };
}
