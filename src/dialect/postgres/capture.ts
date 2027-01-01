import type { AnnouncedCapture } from "../capture";
import { type Sql, int, sql } from "../../statement";
import {
  BIRTH,
  BOOTSTRAP,
  CHANNEL,
  CREATED,
  HIGH_WATER,
  InstallTriggers,
  LOG,
  LOG_TABLE,
  REAPED,
  SEQ,
  SINGLETON,
  STARTED_AT,
} from "./change-log";
import { OPENING, SnapshotPosition } from "./feed-position";
import { SharedPoll } from "./shared-polls";
import { JSON_SYNTAX } from "./sql-json";

/** The advisory lock of the reaper, which a process on `@antelopejs/postgres` takes too. */
const REAP_LOCK = int(7623941058273641);

/**
 * Deletes what is past its retention and records the highest `seq` that went, in one statement, so no
 * feed sees one without the other. A high-water compares only with numbers of the same server start.
 */
function Reap(retentionMs: number): Sql {
  return sql`WITH reaped AS (
  DELETE FROM ${LOG} WHERE ${CREATED} < now() - (${int(retentionMs)}::bigint * interval '1 millisecond') RETURNING ${SEQ}
)
INSERT INTO ${REAPED} AS r (${SINGLETON}, ${HIGH_WATER}, ${STARTED_AT})
SELECT true, COALESCE(max(${SEQ}), 0), pg_postmaster_start_time() FROM reaped
ON CONFLICT (${SINGLETON}) DO UPDATE SET
  ${HIGH_WATER} = CASE WHEN r.${STARTED_AT} = EXCLUDED.${STARTED_AT} THEN GREATEST(r.${HIGH_WATER}, EXCLUDED.${HIGH_WATER}) ELSE EXCLUDED.${HIGH_WATER} END,
  ${STARTED_AT} = EXCLUDED.${STARTED_AT}`;
}

/** Statement triggers that log whole rows into an unlogged table, and announce each commit. */
export const CAPTURE: AnnouncedCapture = {
  log: LOG_TABLE,
  bootstrap: () => BOOTSTRAP,
  birth: BIRTH,
  opening: OPENING,
  position: (opened) => new SnapshotPosition(opened),
  triggers: { kind: "wholeRow", install: InstallTriggers },
  tooDeep: () => false,
  cutAggregate: () => false,
  unbox: (member) => JSON_SYNTAX.present(member),
  channel: CHANNEL,
  sharedPoll: SharedPoll,
  reaper: {
    acquire: sql`SELECT pg_try_advisory_lock(${REAP_LOCK})::int AS acquired`,
    release: sql`SELECT pg_advisory_unlock(${REAP_LOCK})::int AS released`,
    reap: Reap,
  },
};
