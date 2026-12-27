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
  IsJsonBacked,
  type SqlType,
  TEXT,
} from "../../implementations/database/types";
import {
  ID_COLUMN,
  INSTANCE_COLUMN,
  MAX_INSTANCE_ID_CHARS,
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
import { CreateMissing } from "./names";
import { LockName, ReleaseLock, TryLocks } from "./session";
import { MAX_NAME_CHARS, SPELLING } from "./spelling";
import { JSON_SYNTAX } from "./sql-json";
import { PhysicalType } from "./sql-types";
import { StoredType } from "./stored-types";
import { BINARY } from "./text";

const COMMA = sql`, `;

/** One row per captured write, numbered as it is written and so before its transaction commits. */
const LOG_NAME: TableName = { table: "__antelope_changes" };
const LOG = ident(LOG_NAME.table);
/** Per watched table, the highest `seq` that was deleted. */
const REAPED_NAME: TableName = { table: "__antelope_change_reaped" };
const REAPED = ident(REAPED_NAME.table);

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

/** The table the log's birth row names, which is none. */
const NO_TABLE = sql`N''`;

/**
 * Writes the log's birth row if it has none: a row no table logs and no reap deletes, holding a
 * marker of its own. Only a log created again or emptied by hand lacks it.
 */
const BIRTH = sql`INSERT INTO ${LOG} (${TABLE}, ${INSTANCE}, ${OPERATION}) SELECT ${NO_TABLE}, CONVERT(nvarchar(36), NEWID()), N'born' WHERE NOT EXISTS (SELECT 1 FROM ${LOG} WITH (UPDLOCK, HOLDLOCK) WHERE ${TABLE} = ${NO_TABLE})`;

/** The marker of the birth row, so a log created again or emptied reads as another epoch. */
const EPOCH = sql`COALESCE((SELECT TOP (1) b.${INSTANCE} FROM ${LOG} AS b WHERE b.${TABLE} = ${NO_TABLE} ORDER BY b.${SEQ}), N'')`;

/**
 * The highest `seq` below which no transaction is still to commit one. The server hands a
 * `rowversion` out as a row is written, and names the lowest one an open transaction holds. It is
 * read before the rows, so a row that commits between the two reads stays above it.
 */
const FRONTIER = sql`DECLARE @frontier bigint = CAST(MIN_ACTIVE_ROWVERSION() AS bigint) - 1`;

/** A `seq` as the log's index compares it. */
function Version(seq: Sql): Sql {
  return sql`CAST(${seq} AS binary(8))`;
}

const REAPED_TRIGGER = "__antelope_changes_reaped";

/** Records the high-water as rows are deleted, so no feed sees one without the other. */
const RECORD_REAPED = sql`CREATE TRIGGER ${ident(REAPED_TRIGGER)} ON ${LOG} AFTER DELETE AS BEGIN SET NOCOUNT ON; MERGE INTO ${REAPED} WITH (HOLDLOCK) AS r USING (SELECT ${TABLE}, MAX(CAST(${SEQ} AS bigint)) AS ${SEQ} FROM deleted GROUP BY ${TABLE}) AS d ON r.${TABLE} = d.${TABLE} WHEN MATCHED THEN UPDATE SET ${HIGH_WATER} = CASE WHEN r.${HIGH_WATER} < d.${SEQ} THEN d.${SEQ} ELSE r.${HIGH_WATER} END WHEN NOT MATCHED THEN INSERT (${TABLE}, ${HIGH_WATER}) VALUES (d.${TABLE}, d.${SEQ}); END`;

const TABLE_COLUMN = sql`${TABLE} nvarchar(${int(MAX_NAME_CHARS)}) ${BINARY} NOT NULL`;

/** The log, and what was reaped of it. A trigger is made by a batch of its own. */
const BOOTSTRAP: readonly Sql[] = [
  CreateMissing(
    LOG_NAME,
    sql`CREATE TABLE ${LOG} (${SEQ} rowversion NOT NULL PRIMARY KEY CLUSTERED, ${LOGGED_AT} datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(), ${TABLE_COLUMN}, ${INSTANCE} nvarchar(${int(MAX_INSTANCE_ID_CHARS)}) ${BINARY} NOT NULL, ${OPERATION} nvarchar(8) NOT NULL, ${OLD_IMAGE} nvarchar(max) ${BINARY}, ${NEW_IMAGE} nvarchar(max) ${BINARY}, INDEX ${ident("__antelope_changes_tbl")} (${TABLE}, ${SEQ}))`,
  ),
  CreateMissing(
    REAPED_NAME,
    sql`CREATE TABLE ${REAPED} (${TABLE_COLUMN} PRIMARY KEY, ${HIGH_WATER} bigint NOT NULL)`,
  ),
  CreateMissing(
    { table: REAPED_TRIGGER },
    sql`EXEC sys.sp_executesql ${lit(Bind(RECORD_REAPED, SPELLING).sql)}`,
  ),
  BIRTH,
];

/** Set on a session while it moves stored values without changing any document. */
const MOVING = sql`N'antelopejs_moving'`;

/** Runs `statements` with no trigger logging what they change. A session that fails between the two ends. */
export function Unlogged(statements: readonly Sql[]): readonly Sql[] {
  return [
    sql`EXEC sys.sp_set_session_context ${MOVING}, 1`,
    ...statements,
    sql`EXEC sys.sp_set_session_context ${MOVING}, NULL`,
  ];
}

const OPENING_BOX = sql`N'['`;

/**
 * A column as an image holds it. A scalar goes as the JSON value the compiler's own reading turns
 * back into it. A JSON-backed column is boxed in a list of one, so a column holding SQL NULL logs
 * `null` and one holding a JSON null logs `[null]`. The comment names the column's type, so the
 * triggers of a column whose type changed have another name than the ones it had.
 */
function Imaged(row: Sql, { name, type }: CapturedColumn): Sql {
  const value = sql`${row}.${ident(name)}`;
  const written = IsJsonBacked(type)
    ? sql`(${OPENING_BOX} + ${value} + N']')`
    : JSON_SYNTAX.of(value, type.kind);
  return sql`${written} /* ${PhysicalType(type)} */`;
}

function Image(row: Sql, columns: readonly CapturedColumn[]): Sql {
  return JSON_SYNTAX.object(
    columns.map((column) => [column.name, Imaged(row, column)]),
  );
}

const OLD = sql`d`;
const NEW = sql`i`;

/** What tells two rows apart. The server takes texts for equal that differ in the spaces they end with. */
function Compared(row: Sql, columns: readonly CapturedColumn[]): Sql {
  return join(
    columns.flatMap(({ name, type }) => {
      const value = sql`${row}.${ident(name)}`;
      return type.kind === TEXT.kind
        ? [value, sql`DATALENGTH(${value})`]
        : [value];
    }),
    COMMA,
  );
}

const ON_KEY = join(
  [INSTANCE_COLUMN, ID_COLUMN].map(
    (name) => sql`${OLD}.${ident(name)} = ${NEW}.${ident(name)}`,
  ),
  sql` AND `,
);

/**
 * The trigger of each operation, from its first statement to its end. Each logs every row of its
 * statement at once, in the order of their keys: the server keeps them in none of its own.
 */
function Bodies(
  table: string,
  columns: readonly CapturedColumn[],
): readonly TriggerBody[] {
  const logged = (
    operation: ChangeOperation,
    row: Sql,
    images: readonly (readonly [Sql, Sql])[],
    from: Sql,
  ): TriggerBody => {
    const named = images.map(([column]) => column);
    const values = images.map(([, image]) => image);
    return {
      operation,
      body: sql`BEGIN SET NOCOUNT ON; IF SESSION_CONTEXT(${MOVING}) IS NOT NULL RETURN; INSERT INTO ${LOG} (${join([TABLE, INSTANCE, OPERATION, ...named], COMMA)}) SELECT ${join([lit(table), sql`${row}.${ident(INSTANCE_COLUMN)}`, lit(operation), ...values], COMMA)} FROM ${from} ORDER BY ${row}.${ident(INSTANCE_COLUMN)}, ${row}.${ident(ID_COLUMN)}; END`,
    };
  };
  const before = [OLD_IMAGE, Image(OLD, columns)] as const;
  const after = [NEW_IMAGE, Image(NEW, columns)] as const;
  return [
    logged("added", NEW, [after], sql`inserted AS ${NEW}`),
    logged(
      "modified",
      NEW,
      [before, after],
      sql`inserted AS ${NEW} JOIN deleted AS ${OLD} ON ${ON_KEY} WHERE EXISTS (SELECT ${Compared(NEW, columns)} EXCEPT SELECT ${Compared(OLD, columns)})`,
    ),
    logged("removed", OLD, [before], sql`deleted AS ${OLD}`),
  ];
}

const NOTHING = sql`SELECT 1`;

const TRIGGERS: ColumnTriggers = {
  kind: "perColumn",
  bodies: Bodies,
  create: (name, table, trigger) =>
    sql`CREATE TRIGGER ${ident(name)} ON ${ident(table)} AFTER ${EVENTS[trigger.operation]} AS ${trigger.body}`,
  drop: (name) => sql`DROP TRIGGER IF EXISTS ${ident(name)}`,
  refusal: () => undefined,
  /** The first trigger the swap's transaction makes holds the table until it ends. */
  lock: () => NOTHING,
  unlock: NOTHING,
  loggedType: (columnType): SqlType | undefined => StoredType(columnType),
};

/** The `seq`s that had committed when a feed opened, above one that had not: the feed delivers none of them. */
const SETTLED = "settled";

function SettledOf(answer: string): readonly bigint[] {
  return answer === "" ? [] : answer.split(",").map(BigInt);
}

/** The state of the log, beside the events after `after`; one statement reads both at one point. */
function Poll(
  after: bigint,
  request: PollRequest,
  settled: readonly bigint[],
): Sql {
  const ev = ident(request.alias);
  const table = param(request.table.table);
  const passed = settled.filter((seq) => seq > after);
  const tests = [
    sql`${ev}.${TABLE} = ${table}`,
    ...(request.instance === undefined
      ? []
      : [sql`${ev}.${INSTANCE} = ${param(request.instance)}`]),
    sql`${ev}.${SEQ} > ${Version(param(after))}`,
    sql`${ev}.${SEQ} <= ${Version(sql`@frontier`)}`,
    ...(passed.length === 0
      ? []
      : [
          sql`NOT EXISTS (SELECT 1 FROM OPENJSON(${param(`[${passed.join(",")}]`)}) WITH (${SEQ} bigint '$') AS s WHERE ${Version(sql`s.${SEQ}`)} = ${ev}.${SEQ})`,
        ]),
  ];
  const state = sql`SELECT ${EPOCH} AS epoch, (SELECT r.${HIGH_WATER} FROM ${REAPED} AS r WHERE r.${TABLE} = ${table}) AS high_water`;
  const events = sql`SELECT TOP (${int(request.limit)}) CAST(${ev}.${SEQ} AS bigint) AS seq, ${ev}.${OPERATION} AS op, ${request.old} AS old_side, ${request.new} AS new_side FROM ${LOG} AS ${ev} WHERE ${join(tests, sql` AND `)} ORDER BY ${ev}.${SEQ}`;
  return sql`${FRONTIER}; SELECT c.epoch AS epoch, @frontier AS frontier, c.high_water AS high_water, e.seq AS seq, e.op AS op, e.old_side AS old_side, e.new_side AS new_side FROM (${state}) AS c LEFT JOIN (${events}) AS e ON 1 = 1 ORDER BY e.seq`;
}

/** The most rows one reap deletes: from about this many locks on, the server locks the whole table instead. */
const REAP_ROWS = 4000;

/**
 * Deletes the oldest rows past their retention, none a feed cannot have read yet. A row another
 * transaction holds is left for the next reap.
 */
function Reap(retentionMs: number): Sql {
  const seconds = Math.floor(retentionMs / 1000);
  const cutoff = sql`DATEADD(millisecond, ${int(-(retentionMs % 1000))}, DATEADD(second, ${int(-seconds)}, SYSUTCDATETIME()))`;
  return sql`WITH oldest AS (SELECT TOP (${int(REAP_ROWS)}) ${SEQ}, ${LOGGED_AT} FROM ${LOG} WITH (READPAST) WHERE ${TABLE} <> ${NO_TABLE} ORDER BY ${SEQ}) DELETE FROM oldest WHERE ${LOGGED_AT} < ${cutoff} AND ${SEQ} < MIN_ACTIVE_ROWVERSION()`;
}

const REAPER_LOCK = LockName("reaper", LOG_NAME.table);

/** Triggers over the rows a statement wrote, which log a JSON image of each column in its transaction. */
export const CAPTURE: AnnouncedCapture = {
  log: LOG_NAME,
  bootstrap: () => BOOTSTRAP,
  birth: BIRTH,
  opening: sql`${FRONTIER}; SELECT ${EPOCH} AS epoch, @frontier AS frontier, COALESCE((SELECT STRING_AGG(CAST(CAST(l.${SEQ} AS bigint) AS nvarchar(max)), N',') FROM ${LOG} AS l WHERE l.${SEQ} > ${Version(sql`@frontier`)}), N'') AS ${ident(SETTLED)}`,
  position: (opened) => {
    const settled = SettledOf(TextOf(opened, SETTLED));
    return new NumberedPosition(
      TextOf(opened, "epoch"),
      UnsignedOf(opened, "frontier"),
      (after, request) => Poll(after, request, settled),
    );
  },
  triggers: TRIGGERS,
  tooDeep: () => false,
  cutAggregate: () => false,
  unbox: (member) =>
    sql`(SELECT CASE WHEN LEFT(u.[value], 1) = ${OPENING_BOX} THEN SUBSTRING(u.[value], 2, LEN(u.[value]) - 2) END FROM (SELECT ${member} AS [value]) AS u)`,
  /** A commit is told to every feed of the process, which the server says nothing more of. */
  channel: "",
  reaper: {
    acquire: sql`DECLARE @taken int; ${TryLocks([REAPER_LOCK], "Session")}`,
    release: ReleaseLock(REAPER_LOCK),
    reap: Reap,
    batch: REAP_ROWS,
  },
};
