import { createHash } from "node:crypto";

import type { SessionSyntax } from "../types";
import { type Sql, lit, sql } from "../../statement";

const LOCK_VENDOR = "antelopejs:converge";
const LOCK_SEPARATOR = ":";
/** The most characters SQL Server holds of a lock's name. */
const MAX_LOCK_NAME = 255;

/** Raised where the server ends the wait for a lock itself, as it does to break a deadlock. */
const LOCK_LOST = sql`THROW 51000, N'The server ended the wait for a named lock', 1`;

export function LockName(purpose: string, scope: string): string {
  const name = [LOCK_VENDOR, purpose, scope].join(LOCK_SEPARATOR);
  if (name.length <= MAX_LOCK_NAME) {
    return name;
  }
  const digest = createHash("sha256").update(scope).digest("hex");
  return [LOCK_VENDOR, purpose, digest].join(LOCK_SEPARATOR);
}

/** Who holds a lock: the session until it gives it back, or the transaction until it ends. */
type LockOwner = "Session" | "Transaction";

function Request(name: string, owner: LockOwner, timeoutMs: number): Sql {
  return sql`EXEC @taken = sp_getapplock @Resource = ${lit(name)}, @LockMode = 'Exclusive', @LockOwner = ${lit(owner)}, @LockTimeout = ${lit(String(timeoutMs))}`;
}

/**
 * Takes a lock of the database without waiting, or every one of several; one row, `acquired` 1 or 0.
 * An application lock is the database's own, and its request answers a number below 0 where another
 * session holds it.
 */
export function TryLocks(names: readonly string[], owner: LockOwner): Sql {
  return names.reduceRight(
    (rest, name) =>
      sql`${Request(name, owner, 0)}; IF @taken < 0 SELECT 0 AS acquired ELSE BEGIN ${rest} END`,
    sql`SELECT 1 AS acquired`,
  );
}

/** Waits for a lock. */
export function WaitForLock(name: string, owner: LockOwner): Sql {
  return sql`DECLARE @taken int; ${Request(name, owner, -1)}; IF @taken < 0 ${LOCK_LOST}`;
}

export function ReleaseLock(name: string): Sql {
  return sql`EXEC sp_releaseapplock @Resource = ${lit(name)}, @LockOwner = 'Session'`;
}

export const SESSION: SessionSyntax = {
  lockName: LockName,
  acquireLock: (name) =>
    sql`DECLARE @taken int; ${TryLocks([name], "Session")}`,
  releaseLock: ReleaseLock,
};
