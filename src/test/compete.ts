import type { StagedObject } from "@antelopejs/interface-database/common";

import { type Sql, param, sql } from "../statement";
import { AcquireConnection, Read } from "../connection";
import { OnSqlite, PerFamily } from "./native-sql";
import { Run } from "./tables";
import { Pause } from "./watch";

const WAIT_DEADLINE_MS = 10_000;

/** Longer than InnoDB keeps the snapshot it answers `INNODB_TRX` from. */
const POLL_MS = 150;

/** Long enough for a write to take its place behind the transaction that is open, which no catalog of SQLite shows. */
const QUEUED_MS = 50;

function Waits(pattern: string): Sql {
  return PerFamily({
    mysql: sql`SELECT 1 FROM information_schema.INNODB_TRX WHERE trx_state = 'LOCK WAIT' AND trx_query LIKE ${param(pattern)}`,
    postgres: sql`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE ${param(pattern)}`,
    sqlite: sql`SELECT 1`,
    sqlserver: sql`SELECT 1 AS waits FROM sys.dm_exec_requests AS r CROSS APPLY sys.dm_exec_sql_text(r.sql_handle) AS t WHERE r.blocking_session_id <> 0 AND t.text LIKE ${param(pattern)}`,
  });
}

/** Resolves once `ready` holds and a statement whose text is like `pattern` waits for a lock. */
export async function UntilWaiting(
  pattern: string,
  ready: () => boolean = () => true,
): Promise<void> {
  if (OnSqlite()) {
    await Pause(QUEUED_MS);
    return;
  }
  const deadline = Date.now() + WAIT_DEADLINE_MS;
  while (!ready() || (await Read(Waits(pattern))).length === 0) {
    if (Date.now() > deadline) {
      throw new Error("the competing write never waited for the row's lock");
    }
    await Pause(POLL_MS);
  }
}

/**
 * Answers what `query` does to a row `winner` changed in a transaction that commits once a statement
 * whose text is like `pattern` waits for it, or after a pause on SQLite, which shows no waiting statement.
 */
export async function CompeteFor<T>(
  pattern: string,
  winner: Sql,
  query: StagedObject & { run(): Promise<T> },
): Promise<T> {
  const first = await AcquireConnection();
  try {
    await first.begin("session");
    await Run(winner, first);
    const pending = query.run();
    void pending.catch(() => {});
    await UntilWaiting(pattern);
    await first.commit();
    return await pending;
  } catch (err) {
    await first.rollback();
    throw err;
  } finally {
    first.release();
  }
}
