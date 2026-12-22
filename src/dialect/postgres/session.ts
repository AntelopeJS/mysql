import type { SessionSyntax } from "../types";
import { type Sql, lit, sql } from "../../statement";

const LOCK_VENDOR = "antelopejs:converge";
const LOCK_SEPARATOR = ":";

/** The number an advisory lock is taken by, from a name of any length. */
export function LockKey(name: string): Sql {
  return sql`hashtextextended(${lit(name)}, 0)`;
}

/** The name of a convergence lock, which a process on `@antelopejs/postgres` takes too. */
export function LockName(purpose: string, scope: string): string {
  return [LOCK_VENDOR, purpose, scope].join(LOCK_SEPARATOR);
}

/** PostgreSQL's advisory locks are the database's own, so a name needs no database in it. */
export const SESSION: SessionSyntax = {
  lockName: LockName,
  acquireLock: (name) =>
    sql`SELECT pg_try_advisory_lock(${LockKey(name)})::int AS acquired`,
  releaseLock: (name) =>
    sql`SELECT pg_advisory_unlock(${LockKey(name)})::int AS released`,
};
