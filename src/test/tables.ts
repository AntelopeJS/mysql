import { type Sql, ident, int, join, param, sql } from "../statement";
import { type TableName, TableReference } from "../dialect/names";
import { StartReaper } from "../implementations/database/reaper";
import { IsExternal, type Options } from "../config";
import { IsObject } from "../implementations/database/guards";
import {
  AcquireConnection,
  Connect,
  GetDialect,
  GetSchemaPrefix,
  Read,
  type Row,
  type HeldConnection,
  Write,
} from "../connection";
import { OnPostgres, OnSqlite, Quoted } from "./native-sql";

const DIGITS = sql`(SELECT 0 AS d UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9)`;

/** The physical name of a schema's table under the configured prefix, with its namespace where it has one. */
export function PhysicalName(schemaId: string, tableId = "items"): TableName {
  return GetDialect().names.table(GetSchemaPrefix(), schemaId, tableId);
}

/** The physical name of a schema's table alone. */
export function PhysicalTable(schemaId: string, tableId = "items"): string {
  return PhysicalName(schemaId, tableId).table;
}

/** A schema's table under the configured prefix, as a statement names it. */
export function StoredTable(schemaId: string, tableId = "items"): Sql {
  return TableReference(PhysicalName(schemaId, tableId));
}

/**
 * A document as a stored row reads back: a `declared` field that is null stays null on PostgreSQL
 * and is absent on every other engine.
 */
export function AsRead<T extends object>(
  document: T,
  declared: readonly (keyof T)[],
): Partial<T> {
  const read: Partial<T> = { ...document };
  for (const field of OnPostgres() ? [] : declared) {
    if (read[field] === null) {
      delete read[field];
    }
  }
  return read;
}

/** Which rows of the change log a schema's table logged. */
export function LoggedBy(schemaId: string, tableId: string): Sql {
  const { namespace, table } = PhysicalName(schemaId, tableId);
  return namespace === undefined
    ? sql`tbl = ${param(table)}`
    : sql`schema_id = ${param(namespace)} AND table_id = ${param(table)}`;
}

/** Whether the engine's triggers log every row an update touches, unchanged ones included. */
export function LogsWholeRows(): boolean {
  return GetDialect().capture.triggers.kind === "wholeRow";
}

/** The change log, as a statement names it. */
export function LogTable(): Sql {
  return TableReference(GetDialect().capture.log);
}

/** Answers a statement's rows, read on `held` or else on a pooled connection of its own. */
export function ReadOn(statement: Sql, held?: HeldConnection): Promise<Row[]> {
  return held ? held.read(statement) : Read(statement);
}

/**
 * Has the engine read a table's statistics again, so its plans follow the rows just written. A SQLite
 * connection plans by the statistics it last loaded itself, so there the one that reads runs it.
 */
export async function Analyze(
  schemaId: string,
  tableId = "items",
): Promise<void> {
  const table = StoredTable(schemaId, tableId);
  if (OnSqlite()) {
    await Write(sql`ANALYZE ${table}`);
    return;
  }
  await Run(sql`${OnPostgres() ? sql`ANALYZE` : sql`ANALYZE TABLE`} ${table}`);
}

/** Runs a statement that answers no rows, on `held` or else on a pooled connection of its own. */
export async function Run(
  statement: Sql,
  held?: HeldConnection,
): Promise<void> {
  const connection = held ?? (await AcquireConnection());
  try {
    await connection.apply(statement);
  } finally {
    if (!held) {
      connection.release();
    }
  }
}

/** A derived table of `n` from 0 to `10 ** places - 1`, to seed rows with one statement. */
export function Numbers(places: number): Sql {
  const aliases = Array.from({ length: places }, (_, place) =>
    ident(`p${place}`),
  );
  const sum = join(
    aliases.map((alias, place) => sql`${int(10 ** place)} * ${alias}.d`),
    sql` + `,
  );
  const from = join(
    aliases.map((alias) => sql`${DIGITS} AS ${alias}`),
    sql` CROSS JOIN `,
  );
  return sql`(SELECT ${sum} AS n FROM ${from})`;
}

/** What the catalog and the rows of one table read back as, in a stable order. */
export interface TableSnapshot {
  readonly columns: readonly (readonly string[])[];
  readonly indexes: readonly (readonly string[])[];
  readonly triggers: readonly (readonly string[])[];
  readonly rows: readonly (readonly string[])[];
}

function Cells(rows: readonly Row[]): string[][] {
  return rows.map((row) =>
    [...row.entries()].map(([, cell]) =>
      Buffer.isBuffer(cell)
        ? cell.toString("utf8")
        : String(IsObject(cell) ? JSON.stringify(cell) : cell),
    ),
  );
}

/** Rows in the order of their texts, for a table with no column every table has. */
function Sorted(rows: string[][]): string[][] {
  return rows
    .map((cells) => ({ cells, text: JSON.stringify(cells) }))
    .sort((left, right) => (left.text < right.text ? -1 : 1))
    .map(({ cells }) => cells);
}

/** The expression a functional key part indexes, which MariaDB's catalog has no column for. */
export function IndexExpression(): Sql {
  return GetDialect().id === "mysql" ? sql`EXPRESSION` : sql`NULL`;
}

type CatalogReads = Record<"columns" | "indexes" | "triggers", Sql>;

function MysqlCatalog({ table }: TableName): CatalogReads {
  const where = sql`TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${param(table)}`;
  return {
    columns: sql`SELECT COLUMN_NAME, COLUMN_TYPE, EXTRA, COLUMN_COMMENT, GENERATION_EXPRESSION FROM information_schema.COLUMNS WHERE ${where} ORDER BY ORDINAL_POSITION`,
    indexes: sql`SELECT INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME, ${IndexExpression()} AS EXPRESSION, INDEX_COMMENT FROM information_schema.STATISTICS WHERE ${where} ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
    triggers: sql`SELECT TRIGGER_NAME, EVENT_MANIPULATION FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND EVENT_OBJECT_TABLE = ${param(table)} ORDER BY TRIGGER_NAME`,
  };
}

function PostgresCatalog(name: TableName): CatalogReads {
  const relation = sql`to_regclass(${param(Quoted(name.namespace ?? "", name.table))})`;
  return {
    columns: sql`SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) AS fallback FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = ${relation} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
    indexes: sql`SELECT c.relname, i.indisunique, i.indisvalid, m.amname, (SELECT string_agg(pg_get_indexdef(i.indexrelid, part, true), ' | ' ORDER BY part) FROM generate_series(1, i.indnkeyatts) AS part) AS parts, obj_description(i.indexrelid, 'pg_class') AS signature FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_am m ON m.oid = c.relam WHERE i.indrelid = ${relation} ORDER BY c.relname`,
    triggers: sql`SELECT trigger_name, event_manipulation FROM information_schema.triggers WHERE event_object_schema = ${param(name.namespace ?? "")} AND event_object_table = ${param(name.table)} ORDER BY trigger_name, event_manipulation`,
  };
}

function SqliteCatalog({ table }: TableName): CatalogReads {
  const entries = (kind: Sql) =>
    sql`SELECT name, sql FROM sqlite_schema WHERE type = ${kind} AND tbl_name = ${param(table)} ORDER BY name`;
  return {
    columns: sql`SELECT name, type, "notnull", dflt_value FROM pragma_table_xinfo(${param(table)}) ORDER BY cid`,
    indexes: entries(sql`'index'`),
    triggers: sql`SELECT name, CASE WHEN sql LIKE '% AFTER INSERT ON %' THEN 'INSERT' WHEN sql LIKE '% AFTER UPDATE ON %' THEN 'UPDATE' ELSE 'DELETE' END AS event, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ${param(table)} ORDER BY name`,
  };
}

/** Cells that name `table` as every table's do, for a catalog whose objects are named after their table. */
function Unnamed(cells: string[][], { table }: TableName): string[][] {
  return OnSqlite()
    ? cells.map((row) => row.map((cell) => cell.replaceAll(table, "table")))
    : cells;
}

function CatalogOf(table: TableName): CatalogReads {
  if (OnSqlite()) {
    return SqliteCatalog(table);
  }
  return OnPostgres() ? PostgresCatalog(table) : MysqlCatalog(table);
}

/** The names of what the catalog lists on a table: its columns in their order, or its triggers. */
export async function NamesOn(
  table: TableName,
  kind: "columns" | "triggers",
): Promise<string[]> {
  return Cells(await Read(CatalogOf(table)[kind])).map(([name]) => name);
}

/** The table's columns, indexes, triggers and every row, read on `held` when given. */
export async function Snapshot(
  table: TableName,
  held?: HeldConnection,
): Promise<TableSnapshot> {
  const read = async (statement: Sql) => Cells(await ReadOn(statement, held));
  const catalog = CatalogOf(table);
  return {
    columns: await read(catalog.columns),
    indexes: Unnamed(await read(catalog.indexes), table),
    triggers: Unnamed(await read(catalog.triggers), table),
    rows: Sorted(await read(sql`SELECT * FROM ${TableReference(table)}`)),
  };
}

/**
 * Connects the live adapter again with `options`, as `construct` does: an owned instance gets its
 * reaper back, since `Disconnect` stops it.
 */
export async function Reconnect(options: Options): Promise<void> {
  await Connect(options);
  if (!IsExternal()) {
    StartReaper();
  }
}
