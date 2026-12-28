import type {
  AnnouncedCapture,
  CapturedColumn,
  ChangeOperation,
  ColumnTriggers,
  PollRequest,
  TriggerBody,
} from "../capture";
import { TextOf, UnsignedOf } from "../log-cells";
import type { TableName } from "../names";
import { NumberedPosition } from "../numbered-position";
import {
  BOOL,
  FLOAT,
  IsJsonBacked,
  OPAQUE,
  type SqlType,
  TEXT,
  TIMESTAMP,
} from "../../implementations/database/types";
import {
  INSTANCE_COLUMN,
  NEW_IMAGE_COLUMN,
  OLD_IMAGE_COLUMN,
} from "../../implementations/database/utils";
import {
  Bind,
  type Sql,
  ident,
  int,
  join,
  lit,
  param,
  sql,
} from "../../statement";
import { SPELLING } from "./spelling";
import { JSON_SYNTAX } from "./sql-json";
import { PhysicalType } from "./sql-types";

const COMMA = sql`, `;

/** One row per captured write, numbered as it is written: one connection writes at a time, so in commit order. */
const LOG_NAME: TableName = { table: "__antelope_changes" };
const LOG = ident(LOG_NAME.table);
/** Per watched table, the highest `seq` that was deleted. */
const REAPED = ident("__antelope_change_reaped");
/** Holds a row only while a transaction moves stored values without changing any document. */
const MOVING = ident("__antelope_change_moving");

const SEQ = ident("seq");
const LOGGED_AT = ident("logged_at");
const TABLE = ident("tbl");
const INSTANCE = ident("inst");
const OPERATION = ident("op");
const HIGH_WATER = ident("high_water");
const OLD_IMAGE = ident(OLD_IMAGE_COLUMN);
const NEW_IMAGE = ident(NEW_IMAGE_COLUMN);

const EVENTS: Record<ChangeOperation, Sql> = {
  added: sql`INSERT`,
  modified: sql`UPDATE`,
  removed: sql`DELETE`,
};

/** The epoch milliseconds a statement runs at. */
const NOW_MS = sql`CAST(unixepoch('now', 'subsec') * 1000 AS INTEGER)`;

/** The `seq` of the log's birth row, below every `seq` the log hands out. */
const BIRTH_SEQ = sql`0`;

/**
 * Writes the log's birth row if it has none: a row no table logs and no reap deletes, holding a
 * marker of its own. Only a log created again or emptied by hand lacks it.
 */
const BIRTH = sql`INSERT INTO ${LOG} (${SEQ}, ${LOGGED_AT}, ${TABLE}, ${INSTANCE}, ${OPERATION}) VALUES (${BIRTH_SEQ}, ${NOW_MS}, '', lower(hex(randomblob(16))), 'born') ON CONFLICT (${SEQ}) DO NOTHING`;

/** The marker of the birth row, so a log created again or emptied reads as another epoch. */
const EPOCH = sql`COALESCE((SELECT b.${INSTANCE} FROM ${LOG} AS b WHERE b.${SEQ} = ${BIRTH_SEQ}), '')`;

/** The highest `seq` handed out, which SQLite keeps after the rows that had it are gone. */
const FRONTIER = sql`COALESCE((SELECT s.seq FROM sqlite_sequence AS s WHERE s.name = ${lit(LOG_NAME.table)}), 0)`;

/**
 * The log, what was reaped of it, and the mark that keeps a move of stored values out of it.
 *
 * `AUTOINCREMENT` hands out no number twice, even once the row that had it is gone. A trigger
 * records the high-water as rows are deleted, so no feed sees one without the other.
 */
const BOOTSTRAP: readonly Sql[] = [
  sql`CREATE TABLE IF NOT EXISTS ${LOG} (${SEQ} INTEGER PRIMARY KEY AUTOINCREMENT, ${LOGGED_AT} INTEGER NOT NULL, ${TABLE} TEXT NOT NULL, ${INSTANCE} TEXT NOT NULL, ${OPERATION} TEXT NOT NULL, ${OLD_IMAGE} TEXT, ${NEW_IMAGE} TEXT)`,
  sql`CREATE INDEX IF NOT EXISTS ${ident("__antelope_changes_tbl")} ON ${LOG} (${TABLE}, ${SEQ})`,
  sql`CREATE TABLE IF NOT EXISTS ${REAPED} (${TABLE} TEXT PRIMARY KEY, ${HIGH_WATER} INTEGER NOT NULL) WITHOUT ROWID`,
  sql`CREATE TABLE IF NOT EXISTS ${MOVING} (${ident("mark")} INTEGER PRIMARY KEY)`,
  sql`CREATE TRIGGER IF NOT EXISTS ${ident("__antelope_changes_reaped")} AFTER DELETE ON ${LOG} FOR EACH ROW BEGIN INSERT INTO ${REAPED} (${TABLE}, ${HIGH_WATER}) VALUES (OLD.${TABLE}, OLD.${SEQ}) ON CONFLICT (${TABLE}) DO UPDATE SET ${HIGH_WATER} = max(${HIGH_WATER}, excluded.${HIGH_WATER}); END`,
  BIRTH,
];

/** Runs `statements` with no trigger logging what they change, in the transaction the caller holds. */
export function Unlogged(statements: readonly Sql[]): readonly Sql[] {
  return [
    sql`INSERT INTO ${MOVING} (${ident("mark")}) VALUES (1) ON CONFLICT DO NOTHING`,
    ...statements,
    sql`DELETE FROM ${MOVING}`,
  ];
}

/**
 * A column as an image holds it. A scalar goes as the JSON value the compiler's own reading turns
 * back into it. A JSON-backed column is boxed in a list of one, so a column holding SQL NULL logs
 * `null` and one holding a JSON null logs `[null]`. The comment names the column's type, so the
 * triggers of a column whose type changed have another name than the ones it had.
 */
function Imaged(row: Sql, { name, type }: CapturedColumn): Sql {
  const value = sql`${row}.${ident(name)}`;
  const written = IsJsonBacked(type)
    ? sql`('[' || ${value} || ']')`
    : JSON_SYNTAX.of(value, type.kind);
  return sql`${written} /* ${PhysicalType(type)} */`;
}

function Image(row: Sql, columns: readonly CapturedColumn[]): Sql {
  return JSON_SYNTAX.object(
    columns.map((column) => [column.name, Imaged(row, column)]),
  );
}

const OLD = sql`OLD`;
const NEW = sql`NEW`;

/** Whether an update left every column as it was. */
function Unchanged(columns: readonly CapturedColumn[]): Sql {
  return join(
    columns.map(({ name }) => sql`OLD.${ident(name)} IS NEW.${ident(name)}`),
    sql` AND `,
  );
}

const IS_LOGGED = sql`NOT EXISTS (SELECT 1 FROM ${MOVING})`;

/** The trigger of each operation, from its condition to its end. */
function Bodies(
  table: string,
  columns: readonly CapturedColumn[],
): readonly TriggerBody[] {
  const logged = (
    operation: ChangeOperation,
    row: Sql,
    images: readonly (readonly [Sql, Sql])[],
    when: Sql,
  ): TriggerBody => {
    const named = images.map(([column]) => column);
    const values = images.map(([, image]) => image);
    return {
      operation,
      body: sql`WHEN ${when} BEGIN INSERT INTO ${LOG} (${join([LOGGED_AT, TABLE, INSTANCE, OPERATION, ...named], COMMA)}) VALUES (${join([NOW_MS, lit(table), sql`${row}.${ident(INSTANCE_COLUMN)}`, lit(operation), ...values], COMMA)}); END`,
    };
  };
  const before = [OLD_IMAGE, Image(OLD, columns)] as const;
  const after = [NEW_IMAGE, Image(NEW, columns)] as const;
  return [
    logged("added", NEW, [after], IS_LOGGED),
    logged(
      "modified",
      NEW,
      [before, after],
      sql`${IS_LOGGED} AND NOT (${Unchanged(columns)})`,
    ),
    logged("removed", OLD, [before], IS_LOGGED),
  ];
}

/** Each type the module gives a column it stores, as the catalog spells it. */
const LOGGED_TYPES: ReadonlyMap<string, SqlType> = new Map(
  [TEXT, FLOAT, BOOL, TIMESTAMP, OPAQUE].map((type) => [
    Bind(PhysicalType(type), SPELLING).sql.toLowerCase(),
    type,
  ]),
);

const NOTHING = sql`SELECT 1`;

const TRIGGERS: ColumnTriggers = {
  kind: "perColumn",
  bodies: Bodies,
  create: (name, table, trigger) =>
    sql`CREATE TRIGGER ${ident(name)} AFTER ${EVENTS[trigger.operation]} ON ${ident(table)} FOR EACH ROW ${trigger.body}`,
  drop: (name) => sql`DROP TRIGGER IF EXISTS ${ident(name)}`,
  refusal: () => undefined,
  /** The transaction the swap runs in holds the write lock of the whole database. */
  lock: () => NOTHING,
  unlock: NOTHING,
  loggedType: (columnType) => LOGGED_TYPES.get(columnType.toLowerCase()),
};

/**
 * The state of the log, beside the events after `after`; one statement reads both at one point.
 *
 * SQLite looks at the value an event's column is compared with as it plans, and then compiles the
 * statement again at each run, which costs about fifty times the run. The `+` keeps it from looking.
 */
function Poll(after: bigint, request: PollRequest): Sql {
  const ev = ident(request.alias);
  const table = param(request.table.table);
  const scope =
    request.instance === undefined
      ? sql``
      : sql` AND ${ev}.${INSTANCE} = +${param(request.instance)}`;
  const state = sql`SELECT ${EPOCH} AS epoch, ${FRONTIER} AS frontier, (SELECT r.${HIGH_WATER} FROM ${REAPED} AS r WHERE r.${TABLE} = ${table}) AS high_water`;
  const events = sql`SELECT ${ev}.${SEQ} AS seq, ${ev}.${OPERATION} AS op, ${request.old} AS old_side, ${request.new} AS new_side FROM ${LOG} AS ${ev} WHERE ${ev}.${TABLE} = +${table}${scope} AND ${ev}.${SEQ} > ${param(Number(after))} ORDER BY ${ev}.${SEQ} LIMIT ${int(request.limit)}`;
  return sql`SELECT c.epoch AS epoch, c.frontier AS frontier, c.high_water AS high_water, e.seq AS seq, e.op AS op, e.old_side AS old_side, e.new_side AS new_side FROM (${state}) AS c LEFT JOIN (${events}) AS e ON TRUE ORDER BY e.seq`;
}

/**
 * The tables with a row after `after`. The rows after a `seq` are few and the index on the table
 * holds the whole log, so `NOT INDEXED` keeps SQLite on the rows, which `seq` itself orders.
 */
function ChangedTables(after: bigint): Sql {
  return sql`SELECT DISTINCT ${TABLE} AS tbl FROM ${LOG} NOT INDEXED WHERE ${SEQ} > ${param(Number(after))}`;
}

/** The most rows one reap deletes, so none holds the event loop or the write lock for long. */
const REAP_ROWS = 5000;

/** Deletes the oldest rows past their retention. Rows are logged in `seq` order, so no index is needed on their time. */
function Reap(retentionMs: number): Sql {
  const oldest = sql`SELECT o.${SEQ} FROM ${LOG} AS o WHERE o.${SEQ} > ${BIRTH_SEQ} ORDER BY o.${SEQ} LIMIT ${int(REAP_ROWS)}`;
  return sql`DELETE FROM ${LOG} WHERE ${SEQ} IN (${oldest}) AND ${LOGGED_AT} < ${NOW_MS} - ${int(retentionMs)}`;
}

/** Row triggers that log a JSON image of each column, in the transaction of the write. */
export const CAPTURE: AnnouncedCapture = {
  log: LOG_NAME,
  bootstrap: () => BOOTSTRAP,
  birth: BIRTH,
  opening: sql`SELECT ${EPOCH} AS epoch, ${FRONTIER} AS frontier`,
  position: (opened) =>
    new NumberedPosition(
      TextOf(opened, "epoch"),
      UnsignedOf(opened, "frontier"),
      Poll,
    ),
  triggers: TRIGGERS,
  tooDeep: () => false,
  cutAggregate: () => false,
  unbox: (member) => sql`(${member} -> '$[0]')`,
  /** A commit is told without its tables, which `standing` then finds in the log. */
  channel: "",
  standing: {
    frontier: sql`SELECT ${EPOCH} AS epoch, ${FRONTIER} AS frontier, 0 AS pending`,
    changedTables: ChangedTables,
  },
  reaper: {
    acquire: sql`SELECT 1 AS acquired`,
    release: sql`SELECT 1 AS released`,
    reap: Reap,
    batch: REAP_ROWS,
  },
};
