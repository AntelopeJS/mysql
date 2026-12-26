import type { ChangeOperation } from "../capture";
import { TableLabel, type TableName, TableReference } from "../names";
import { type Sql, ident, join, lit, sql } from "../../statement";
import {
  ID_COLUMN,
  INSTANCE_COLUMN,
  NEW_IMAGE_COLUMN,
  OLD_IMAGE_COLUMN,
} from "../../implementations/database/utils";
import { REGISTRY_NAMESPACE } from "./names";

const COMMA = sql`, `;

export const LOG_TABLE: TableName = {
  namespace: REGISTRY_NAMESPACE,
  table: "changes",
};

export const LOG = TableReference(LOG_TABLE);

/** One row: the highest `seq` the reaper has deleted since the server started. */
export const REAPED = TableReference({
  namespace: REGISTRY_NAMESPACE,
  table: "changes_reaped",
});

export const SEQ = ident("seq");
export const TXID = ident("txid");
export const CREATED = ident("created_at");
export const SCHEMA = ident("schema_id");
export const TABLE = ident("table_id");
export const INSTANCE = ident("instance");
export const OPERATION = ident("op");
export const SINGLETON = ident("singleton");
export const HIGH_WATER = ident("high_water");
export const STARTED_AT = ident("postmaster_started_at");

const OLD_IMAGE = ident(OLD_IMAGE_COLUMN);
const NEW_IMAGE = ident(NEW_IMAGE_COLUMN);

/** The channel every logged change is announced on, with the table's `schema.table` as the payload. */
export const CHANNEL = "antelopejs_changes";

/** The `seq` of the log's birth row, below every `seq` the log's sequence hands out. */
export const BIRTH_SEQ = sql`0`;

/**
 * Writes the log's birth row if it has none: a row no table logs, holding a marker of its own, dated
 * so the reaper never deletes it.
 *
 * The log is unlogged, so the recovery that follows a crashed backend empties it and restarts its
 * sequence, while the server's start time stays as it was. The birth row goes with the rest, which is
 * how a feed tells. A high-water above the last number the sequence handed out counts numbers of a
 * sequence that is gone, so it goes as the new row is written: kept, it would stand above every event
 * logged since. Any other stays, for the feeds of a process on `@antelopejs/postgres`, which writes no
 * birth row and tells what it lost by the high-water alone.
 */
export const BIRTH = sql`WITH ${ident("born")} AS (
  INSERT INTO ${LOG} (${join([SEQ, CREATED, SCHEMA, TABLE, INSTANCE, OPERATION], COMMA)})
  VALUES (${BIRTH_SEQ}, 'infinity', '', '', gen_random_uuid()::text, 'born')
  ON CONFLICT (${SEQ}) DO NOTHING
  RETURNING ${SEQ}
)
DELETE FROM ${REAPED} WHERE EXISTS (SELECT 1 FROM ${ident("born")})
  AND ${HIGH_WATER} > COALESCE(pg_sequence_last_value(pg_get_serial_sequence(${lit(TableLabel(LOG_TABLE))}, 'seq')::regclass), 0)`;

const OLD_TABLE = ident("old_table");
const NEW_TABLE = ident("new_table");
const OLD_ROW = sql`o`;
const NEW_ROW = sql`n`;

/**
 * The whole transition-table row, written `alias.*` rather than as a bare alias: a bare
 * `to_jsonb(n)` resolves `n` as a column first, so a field named `n` would log its scalar.
 */
function WholeRow(alias: Sql): Sql {
  return sql`to_jsonb(${alias}.*)`;
}

/** What the trigger of one operation is named after, what it reads and what it logs. */
interface OperationTrigger {
  readonly event: Sql;
  readonly name: string;
  readonly function: Sql;
  readonly referencing: Sql;
  readonly images: readonly Sql[];
  readonly select: Sql;
}

function FunctionNamed(name: string): Sql {
  return TableReference({ namespace: REGISTRY_NAMESPACE, table: name });
}

/**
 * An update pairs the rows before and after it on the primary key, which no write of the module
 * reassigns.
 */
const TRIGGERS: Record<ChangeOperation, OperationTrigger> = {
  added: {
    event: sql`INSERT`,
    name: "antelopejs_changes_insert",
    function: FunctionNamed("changes_added"),
    referencing: sql`NEW TABLE AS ${NEW_TABLE}`,
    images: [NEW_IMAGE],
    select: sql`${NEW_ROW}.${ident(INSTANCE_COLUMN)}, ${lit("added")}, ${WholeRow(NEW_ROW)} FROM ${NEW_TABLE} ${NEW_ROW}`,
  },
  modified: {
    event: sql`UPDATE`,
    name: "antelopejs_changes_update",
    function: FunctionNamed("changes_modified"),
    referencing: sql`OLD TABLE AS ${OLD_TABLE} NEW TABLE AS ${NEW_TABLE}`,
    images: [OLD_IMAGE, NEW_IMAGE],
    select: sql`${NEW_ROW}.${ident(INSTANCE_COLUMN)}, ${lit("modified")}, ${WholeRow(OLD_ROW)}, ${WholeRow(NEW_ROW)}
FROM ${NEW_TABLE} ${NEW_ROW}
JOIN ${OLD_TABLE} ${OLD_ROW} ON ${OLD_ROW}.${ident(INSTANCE_COLUMN)} = ${NEW_ROW}.${ident(INSTANCE_COLUMN)} AND ${OLD_ROW}.${ident(ID_COLUMN)} = ${NEW_ROW}.${ident(ID_COLUMN)}`,
  },
  removed: {
    event: sql`DELETE`,
    name: "antelopejs_changes_delete",
    function: FunctionNamed("changes_removed"),
    referencing: sql`OLD TABLE AS ${OLD_TABLE}`,
    images: [OLD_IMAGE],
    select: sql`${OLD_ROW}.${ident(INSTANCE_COLUMN)}, ${lit("removed")}, ${WholeRow(OLD_ROW)} FROM ${OLD_TABLE} ${OLD_ROW}`,
  },
};

/**
 * Logs what the transition tables hold, announces the table, and stops. It runs in the session of
 * whoever writes the table, so it states its own `search_path`: `to_jsonb` is the server's own.
 */
function CreateFunction(trigger: OperationTrigger): Sql {
  const columns = [SCHEMA, TABLE, INSTANCE, OPERATION, ...trigger.images];
  return sql`CREATE OR REPLACE FUNCTION ${trigger.function}() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
INSERT INTO ${LOG} (${join(columns, COMMA)})
SELECT TG_TABLE_SCHEMA, TG_TABLE_NAME, ${trigger.select};
PERFORM pg_notify(${lit(CHANNEL)}, TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME);
RETURN NULL;
END
$fn$`;
}

/**
 * The log, the reaper's high-water, the functions that fill the first, and its birth row.
 *
 * The log is unlogged, since no feed replays events from before it opened. A row holds the whole
 * physical row, so one function serves every table, and a row logged before a column was added still
 * reads after it.
 */
export const BOOTSTRAP: readonly Sql[] = [
  sql`CREATE UNLOGGED TABLE IF NOT EXISTS ${LOG} (
  ${SEQ} bigserial PRIMARY KEY,
  ${TXID} xid8 NOT NULL DEFAULT pg_current_xact_id(),
  ${CREATED} timestamptz NOT NULL DEFAULT now(),
  ${SCHEMA} text NOT NULL,
  ${TABLE} text NOT NULL,
  ${INSTANCE} text NOT NULL,
  ${OPERATION} text NOT NULL,
  ${OLD_IMAGE} jsonb,
  ${NEW_IMAGE} jsonb
)`,
  sql`CREATE INDEX IF NOT EXISTS ${ident("changes_feed")} ON ${LOG} (${join([SCHEMA, TABLE, SEQ], COMMA)})`,
  sql`CREATE TABLE IF NOT EXISTS ${REAPED} (
  ${SINGLETON} boolean PRIMARY KEY DEFAULT true CHECK (${SINGLETON}),
  ${HIGH_WATER} bigint NOT NULL,
  ${STARTED_AT} timestamptz NOT NULL
)`,
  ...Object.values(TRIGGERS).map(CreateFunction),
  BIRTH,
];

/**
 * The statement triggers that put a table's writes in the log. A write of many rows runs its
 * function once, over all of them, and `OR REPLACE` lets two processes install at once: the second
 * waits for the first and leaves the table as it was.
 */
export function InstallTriggers(table: TableName): readonly Sql[] {
  return Object.values(TRIGGERS).map(
    (
      trigger,
    ) => sql`CREATE OR REPLACE TRIGGER ${ident(trigger.name)} AFTER ${trigger.event} ON ${TableReference(table)}
REFERENCING ${trigger.referencing}
FOR EACH STATEMENT EXECUTE FUNCTION ${trigger.function}()`,
  );
}
