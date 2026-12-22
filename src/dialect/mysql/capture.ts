import type {
  CapturedColumn,
  ChangeOperation,
  ColumnTriggers,
  NumberedCapture,
  NumberingSyntax,
  PollRequest,
  TriggerBody,
} from "../capture";
import { TextOf, UnsignedOf } from "../log-cells";
import { NumberedPosition } from "../numbered-position";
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
import { MAX_IDENTIFIER_CHARS, SPELLING } from "./spelling";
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
  MAX_INSTANCE_ID_CHARS,
  NEW_IMAGE_COLUMN,
  OLD_IMAGE_COLUMN,
} from "../../implementations/database/utils";
import type { JsonSyntax } from "../sql-types";
import type { SqlSyntax } from "../types";
import { CheckFailed, CheckedRows } from "./checked-rows";
import type { Flavour } from "./flavour";

const COMMA = sql`, `;

/** One row per captured write, numbered by `seq` only once its transaction has committed. */
const LOG_NAME = "__antelope_changes";
const LOG = ident(LOG_NAME);
/** One row: the next `seq` to hand out, and the epoch the log was created in. */
const CLOCK = ident("__antelope_change_clock");
/** Per watched table, the highest `seq` the reaper has deleted. */
const REAPED = ident("__antelope_change_reaped");

/** The one row of the clock. */
const CLOCK_ROW = sql`1`;

/** The widest operation name the log stores. */
const OPERATION_CHARS = 8;

const ID = ident("id");
const SEQ = ident("seq");
const SEQUENCED_AT = ident("sequenced_at");
const TABLE = ident("tbl");
const INSTANCE = ident("inst");
const OPERATION = ident("op");
const NEXT_SEQ = ident("next_seq");
const EPOCH = ident("epoch");
const LOG_ID = ident("log_id");
const HIGH_WATER = ident("high_water");
const OLD_IMAGE = ident(OLD_IMAGE_COLUMN);
const NEW_IMAGE = ident(NEW_IMAGE_COLUMN);

const EVENTS: Record<ChangeOperation, Sql> = {
  added: sql`INSERT`,
  modified: sql`UPDATE`,
  removed: sql`DELETE`,
};

/** A `seq` bound as text and read as the unsigned integer the column holds, so its index serves it. */
function Seq(value: bigint): Sql {
  return sql`CAST(${param(value.toString())} AS UNSIGNED)`;
}

/** How many characters of a log's identity the clock records. */
const LOG_ID_CHARS = 36;

/**
 * The identity of the log as it stands: a digest of the comment it was created with and of the
 * second the server last created or altered it in. A dump or a copy of its definition carries the
 * comment, but the server stamps the table it creates from one with a time of its own.
 */
const CURRENT_LOG_ID = sql`(SELECT LEFT(SHA2(CONCAT_WS(':', TABLE_COMMENT, UNIX_TIMESTAMP(CREATE_TIME)), 256), ${int(LOG_ID_CHARS)}) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${lit(LOG_NAME)})`;

/** The `seq` of the log's birth row, below every `seq` the clock hands out. */
const BIRTH_SEQ = sql`0`;

/**
 * Writes the log's birth row if it has none: a row no table logs, under a `seq` no pass hands out
 * or reaps, holding a marker of its own. Only a `TRUNCATE` or a hand-made delete takes it away.
 */
const BIRTH = sql`INSERT IGNORE INTO ${LOG} (${SEQ}, ${TABLE}, ${INSTANCE}, ${OPERATION}) VALUES (${BIRTH_SEQ}, '', UUID(), 'born')`;

/**
 * The epoch a feed reads: the clock's own, the identity of the log as it stands, and the marker of
 * its birth row. A log created again or altered has another identity, and an emptied log has lost
 * its birth row, so each reads as another epoch, and a feed that opened before it ends.
 */
function LogEpoch(clockEpoch: Sql): Sql {
  const birth = sql`(SELECT b.${INSTANCE} FROM ${LOG} AS b WHERE b.${SEQ} = ${BIRTH_SEQ})`;
  return sql`CONCAT_WS(':', ${clockEpoch}, ${CURRENT_LOG_ID}, ${birth})`;
}

/**
 * The clock is seeded with `INSERT IGNORE`, which only reads the row it finds: an upsert would take
 * that row's lock shared and then exclusive, and two registrations doing so at once deadlock.
 *
 * The log carries an identity, from a comment chosen when the module creates it and the time the
 * server created or last altered it at, and a birth row. A feed reads both with every epoch.
 */
function Bootstrap(flavour: Flavour, logId: string): readonly Sql[] {
  const options = sql`ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=${lit(flavour.binaryCollation)}`;
  const log = [
    sql`${ID} BIGINT UNSIGNED NOT NULL AUTO_INCREMENT`,
    sql`${SEQ} BIGINT UNSIGNED NULL`,
    sql`${SEQUENCED_AT} DATETIME(6) NULL`,
    sql`${TABLE} VARCHAR(${int(MAX_IDENTIFIER_CHARS)}) NOT NULL`,
    sql`${INSTANCE} VARCHAR(${int(MAX_INSTANCE_ID_CHARS)}) NOT NULL`,
    sql`${OPERATION} VARCHAR(${int(OPERATION_CHARS)}) NOT NULL`,
    sql`${OLD_IMAGE} ${flavour.jsonType} NULL`,
    sql`${NEW_IMAGE} ${flavour.jsonType} NULL`,
    sql`PRIMARY KEY (${ID})`,
    sql`UNIQUE KEY ${SEQ} (${SEQ})`,
    sql`KEY ${ident("tbl_seq")} (${TABLE}, ${SEQ})`,
    sql`KEY ${SEQUENCED_AT} (${SEQUENCED_AT})`,
  ];
  const clock = [
    sql`${ID} TINYINT UNSIGNED NOT NULL`,
    sql`${NEXT_SEQ} BIGINT UNSIGNED NOT NULL`,
    sql`${EPOCH} CHAR(36) NOT NULL`,
    sql`${LOG_ID} CHAR(${int(LOG_ID_CHARS)}) NOT NULL`,
    sql`PRIMARY KEY (${ID})`,
  ];
  const reaped = [
    sql`${TABLE} VARCHAR(${int(MAX_IDENTIFIER_CHARS)}) NOT NULL`,
    sql`${HIGH_WATER} BIGINT UNSIGNED NOT NULL`,
    sql`PRIMARY KEY (${TABLE})`,
  ];
  return [
    sql`CREATE TABLE IF NOT EXISTS ${LOG} (${join(log, COMMA)}) ${options} COMMENT = ${lit(logId)}`,
    sql`CREATE TABLE IF NOT EXISTS ${CLOCK} (${join(clock, COMMA)}) ${options}`,
    sql`CREATE TABLE IF NOT EXISTS ${REAPED} (${join(reaped, COMMA)}) ${options}`,
    sql`INSERT IGNORE INTO ${CLOCK} (${ID}, ${NEXT_SEQ}, ${EPOCH}, ${LOG_ID}) VALUES (${CLOCK_ROW}, 1, UUID(), ${CURRENT_LOG_ID})`,
    BIRTH,
  ];
}

/**
 * The deepest a JSON-backed column's value is boxed in its image: the image's object and the box
 * take two of the levels the engine stores, and `JSON_DEPTH` counts a level for the scalar inside
 * the deepest container, so a value of that depth nests no more containers than are left. The box
 * also leaves room for the containers the engine's hold nests an image in as a poll reads it.
 */
const IMAGE_LEVELS = 2;

/**
 * A column as an image holds it. A scalar goes as the JSON value the compiler's own reading turns
 * back into it. A JSON-backed column is boxed in a one-element array, so a column holding SQL NULL
 * logs `null` and one holding a JSON null logs `[null]`. A value too deep for the box and the image
 * around it goes as its JSON text, a string, since the engine refuses to store a document past its
 * depth limit and the write that logs it would fail. Only such a value goes as text, because a feed
 * parses text back, and MySQL 8.4's parser reads some doubles of 17 significant digits as a
 * neighbour.
 */
function Imaged(engine: ImageSyntax, row: Sql, column: CapturedColumn): Sql {
  const { json } = engine;
  const value = sql`${row}.${ident(column.name)}`;
  if (IsJsonBacked(column.type)) {
    return sql`IF(JSON_DEPTH(${value}) <= ${int(engine.boxedDepth)}, JSON_ARRAY(${value}), ${json.of(json.text(value), "text")})`;
  }
  return json.of(value, column.type.kind);
}

/** What an image and its trigger are written with: the JSON syntax, the deepest value boxed, and how JSON compares. */
interface ImageSyntax {
  readonly json: JsonSyntax;
  readonly boxedDepth: number;
  /** Whether `<=>` compares JSON values as text, as MariaDB's does. */
  readonly comparesText: boolean;
}

function Image(
  engine: ImageSyntax,
  row: Sql,
  columns: readonly CapturedColumn[],
): Sql {
  const members = columns.map(
    (column) => sql`${lit(column.name)}, ${Imaged(engine, row, column)}`,
  );
  return sql`JSON_OBJECT(${join(members, COMMA)})`;
}

/** The key columns `_id` and `_instance`, text of a bounded width rather than a field's type. */
const BOUNDED_TEXT = /^varchar\(\d+\)$/;

/** Each type a stored field's column is created with, as the catalog spells it, and how it is logged. */
function LoggedTypes(syntax: SqlSyntax): ReadonlyMap<string, SqlType> {
  return new Map(
    [TEXT, FLOAT, BOOL, TIMESTAMP, OPAQUE].map((type) => [
      Bind(syntax.physical(type), SPELLING).sql.toLowerCase(),
      type,
    ]),
  );
}

function LoggedType(
  logged: ReadonlyMap<string, SqlType>,
  columnType: string,
): SqlType | undefined {
  const spelled = columnType.toLowerCase();
  return BOUNDED_TEXT.test(spelled) ? TEXT : logged.get(spelled);
}

/** Set on a session whose updates move stored values without changing any document. */
export const MOVING = sql`@antelopejs_moving`;

const OLD = sql`OLD`;
const NEW = sql`NEW`;

/**
 * Whether an update left every column as it was. A JSON column compares as JSON where the engine
 * compares JSON as text, so a write that only reorders an object's keys changes nothing.
 */
function Unchanged(
  image: ImageSyntax,
  columns: readonly CapturedColumn[],
): Sql {
  const same = columns.map((column) => {
    const before = sql`${OLD}.${ident(column.name)}`;
    const after = sql`${NEW}.${ident(column.name)}`;
    return image.comparesText && IsJsonBacked(column.type)
      ? image.json.same(before, after)
      : sql`${before} <=> ${after}`;
  });
  return join(same, sql` AND `);
}

function Triggers(
  image: ImageSyntax,
  table: string,
  columns: readonly CapturedColumn[],
): readonly TriggerBody[] {
  const named = lit(table);
  const instance = (row: Sql) => sql`${row}.${ident(INSTANCE_COLUMN)}`;
  const head = (images: Sql) =>
    sql`INSERT INTO ${LOG} (${TABLE}, ${INSTANCE}, ${OPERATION}, ${images})`;
  return [
    {
      operation: "added",
      body: sql`${head(NEW_IMAGE)} VALUES (${named}, ${instance(NEW)}, 'added', ${Image(image, NEW, columns)})`,
    },
    {
      operation: "modified",
      body: sql`IF ${MOVING} IS NULL AND NOT (${Unchanged(image, columns)}) THEN ${head(sql`${OLD_IMAGE}, ${NEW_IMAGE}`)} VALUES (${named}, ${instance(NEW)}, 'modified', ${Image(image, OLD, columns)}, ${Image(image, NEW, columns)}); END IF`,
    },
    {
      operation: "removed",
      body: sql`${head(OLD_IMAGE)} VALUES (${named}, ${instance(OLD)}, 'removed', ${Image(image, OLD, columns)})`,
    },
  ];
}

/**
 * The clock's row, then the events up to its frontier. Where the engine has no lateral join, the
 * events read the frontier from the clock themselves, which one statement reads at one point.
 */
function Poll(flavour: Flavour, after: bigint, request: PollRequest): Sql {
  const ev = ident(request.alias);
  const table = param(request.table.table);
  const scope =
    request.instance === undefined
      ? sql``
      : sql` AND ${ev}.${INSTANCE} = ${param(request.instance)}`;
  const header = sql`SELECT ${LogEpoch(sql`k.${EPOCH}`)} AS epoch, k.${NEXT_SEQ} - 1 AS frontier, (SELECT r.${HIGH_WATER} FROM ${REAPED} AS r WHERE r.${TABLE} = ${table}) AS high_water FROM ${CLOCK} AS k WHERE k.${ID} = ${CLOCK_ROW}`;
  const frontier = flavour.lateral
    ? sql`c.frontier`
    : sql`(SELECT f.${NEXT_SEQ} - 1 FROM ${CLOCK} AS f WHERE f.${ID} = ${CLOCK_ROW})`;
  const events = sql`SELECT ${ev}.${SEQ} AS seq, ${ev}.${OPERATION} AS op, ${request.old} AS old_side, ${request.new} AS new_side FROM ${LOG} AS ${ev} WHERE ${ev}.${TABLE} = ${table}${scope} AND ${ev}.${SEQ} > ${Seq(after)} AND ${ev}.${SEQ} <= ${frontier} ORDER BY ${ev}.${SEQ} LIMIT ${int(request.limit)}`;
  const join = flavour.lateral ? sql`LEFT JOIN LATERAL` : sql`LEFT JOIN`;
  return sql`SELECT c.epoch AS epoch, c.frontier AS frontier, c.high_water AS high_water, e.seq AS seq, e.op AS op, e.old_side AS old_side, e.new_side AS new_side FROM (${header}) AS c ${join} (${events}) AS e ON TRUE ORDER BY e.seq`;
}

/**
 * Numbers the rows in the order of `ids`. The rows are also named in the `WHERE`, so the server
 * reads them by key: MariaDB otherwise scans the log beside a `JSON_TABLE` of a bound list, and
 * waits on the row of a transaction still open, which the sequencer skipped.
 */
function Stamp(ids: readonly string[], first: bigint): Sql {
  const numbered = sql`JSON_TABLE(${param(JSON.stringify(ids))}, '$[*]' COLUMNS (n FOR ORDINALITY, id BIGINT UNSIGNED PATH '$')) AS v`;
  const named = join(
    ids.map((id) => sql`CAST(${param(id)} AS UNSIGNED)`),
    COMMA,
  );
  return sql`UPDATE ${LOG} AS c JOIN ${numbered} ON c.${ID} = v.id SET c.${SEQ} = ${Seq(first)} + v.n - 1, c.${SEQUENCED_AT} = UTC_TIMESTAMP(6) WHERE c.${ID} IN (${named})`;
}

/** `You do not have the SUPER privilege and binary logging is enabled`, raised by `CREATE TRIGGER`. */
const BINARY_LOG_REFUSAL = 1419;

const TRIGGER_REFUSAL = `A change feed needs row triggers on the table, and MySQL refused to create one (errno ${BINARY_LOG_REFUSAL}): the server has binary logging on, which lets only an account with the SUPER privilege create a trigger unless log_bin_trust_function_creators is 1. Either grant the account in the configured url that privilege (GRANT SUPER ON *.* TO the account), or set the variable on the server (SET GLOBAL log_bin_trust_function_creators = 1, and in its configuration file to keep it across a restart). See https://dev.mysql.com/doc/refman/8.4/en/stored-programs-logging.html`;

function TriggerRefusal(error: Error): string | undefined {
  const refused = "errno" in error && error.errno === BINARY_LOG_REFUSAL;
  return refused ? TRIGGER_REFUSAL : undefined;
}

/** The numbered rows a reap through `through` takes, which never include the birth row. */
function Reaped(through: bigint): Sql {
  return sql`${SEQ} > ${BIRTH_SEQ} AND ${SEQ} <= ${Seq(through)}`;
}

/** Microseconds in a millisecond, which `INTERVAL` takes the retention in. */
const MICROSECONDS_PER_MS = 1000;

/** `ER_CUT_VALUE_GROUP_CONCAT`: an aggregate passed `max_allowed_packet` and was cut short. */
const CUT_AGGREGATE = 1260;

const FRONTIER = sql`SELECT ${LogEpoch(EPOCH)} AS epoch, ${NEXT_SEQ} - 1 AS frontier, EXISTS (SELECT 1 FROM ${LOG} WHERE ${SEQ} IS NULL) AS pending FROM ${CLOCK} WHERE ${ID} = ${CLOCK_ROW}`;

const NUMBERING: NumberingSyntax = {
  lockClock: (wait) =>
    sql`SELECT ${NEXT_SEQ} AS next_seq, ${EPOCH} AS epoch FROM ${CLOCK} WHERE ${ID} = ${CLOCK_ROW} FOR UPDATE${wait ? sql`` : sql` SKIP LOCKED`}`,
  unsequenced: (limit) =>
    sql`SELECT ${ID} AS id FROM ${LOG} WHERE ${SEQ} IS NULL ORDER BY ${ID} LIMIT ${int(limit)}`,
  stamp: Stamp,
  advance: (count) =>
    sql`UPDATE ${CLOCK} SET ${NEXT_SEQ} = ${NEXT_SEQ} + ${int(count)} WHERE ${ID} = ${CLOCK_ROW}`,
  frontier: FRONTIER,
  changedTables: (after) =>
    sql`SELECT DISTINCT ${TABLE} AS tbl FROM ${LOG} WHERE ${SEQ} > ${Seq(after)}`,
  reapThrough: (retentionMs, limit) =>
    sql`SELECT MAX(b.${SEQ}) AS through FROM (SELECT ${SEQ} FROM ${LOG} WHERE ${SEQUENCED_AT} < UTC_TIMESTAMP(6) - INTERVAL ${int(retentionMs * MICROSECONDS_PER_MS)} MICROSECOND ORDER BY ${SEQUENCED_AT} LIMIT ${int(limit)}) AS b`,
  raiseReaped: (through) =>
    sql`INSERT INTO ${REAPED} (${TABLE}, ${HIGH_WATER}) SELECT d.${TABLE}, d.${HIGH_WATER} FROM (SELECT ${TABLE}, MAX(${SEQ}) AS ${HIGH_WATER} FROM ${LOG} WHERE ${Reaped(through)} GROUP BY ${TABLE}) AS d ON DUPLICATE KEY UPDATE ${HIGH_WATER} = GREATEST(${REAPED}.${HIGH_WATER}, d.${HIGH_WATER})`,
  reap: (through) => sql`DELETE FROM ${LOG} WHERE ${Reaped(through)}`,
};

/** The family's capture: a numbered log, filled by row triggers that name each column they log. */
export interface FamilyCapture extends NumberedCapture {
  readonly triggers: ColumnTriggers;
}

export function CaptureOf(flavour: Flavour, syntax: SqlSyntax): FamilyCapture {
  const image: ImageSyntax = {
    json: syntax.json,
    boxedDepth: flavour.maxJsonNesting - IMAGE_LEVELS - flavour.heldNesting,
    comparesText: flavour.jsonEquals !== undefined,
  };
  const { json } = syntax;
  const logged = LoggedTypes(syntax);
  return {
    log: { table: LOG_NAME },
    bootstrap: (logId) => Bootstrap(flavour, logId),
    birth: BIRTH,
    opening: FRONTIER,
    position: (opened) =>
      new NumberedPosition(
        TextOf(opened, "epoch"),
        UnsignedOf(opened, "frontier"),
        (after, request) => Poll(flavour, after, request),
      ),
    triggers: {
      kind: "perColumn",
      bodies: (table, columns) => Triggers(image, table, columns),
      create: (name, table, trigger) =>
        sql`CREATE TRIGGER ${ident(name)} AFTER ${EVENTS[trigger.operation]} ON ${ident(table)} FOR EACH ROW ${trigger.body}`,
      drop: (name) => sql`DROP TRIGGER IF EXISTS ${ident(name)}`,
      refusal: TriggerRefusal,
      lock: (table) => sql`LOCK TABLES ${ident(table)} WRITE`,
      unlock: sql`UNLOCK TABLES`,
      loggedType: (columnType) => LoggedType(logged, columnType),
    },
    tooDeep: (error) =>
      "errno" in error && error.errno === flavour.tooDeepErrno,
    cutAggregate: (error) => "errno" in error && error.errno === CUT_AGGREGATE,
    warnings: flavour.warnsTooDeep
      ? {
          list: sql`SHOW WARNINGS`,
          clear: sql`SELECT 1 FROM (SELECT 1) AS ${ident("cleared")}`,
          count: sql`SELECT @@warning_count AS ${ident("warnings")}`,
          checked: CheckedRows,
          checkFailed: CheckFailed,
        }
      : undefined,
    unbox: (member) =>
      sql`(CASE WHEN ${json.is(member, ["array"])} THEN JSON_EXTRACT(${member}, '$[0]') WHEN ${json.is(member, ["string"])} THEN ${json.parse(sql`JSON_UNQUOTE(${member})`)} END)`,
    numbering: NUMBERING,
  };
}
