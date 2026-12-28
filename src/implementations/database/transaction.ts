import {
  AcquireConnection,
  GetDialect,
  type HeldConnection,
  IsUnacquired,
} from "../../connection";
import type { Isolation } from "../../driver";
import type { Sql } from "../../statement";

/**
 * How many times a unit runs before its last failure is the answer, by why it failed. A deadlock
 * is found at once and lets the other transaction through, so it is cheap to run again, and
 * writers that lock rows in opposite orders keep meeting until a pause sets them apart. A lock
 * wait already waited the server's whole timeout. Any other failure `retries` accepts, a lost race
 * to insert one key, is settled by its first rerun.
 */
const ATTEMPTS = { deadlock: 12, lockWait: 3, accepted: 3 } as const;

/** The longest pause before a deadlocked unit runs again, in milliseconds. */
const MAX_PAUSE_MS = 400;

/** The first pause's bound, which doubles with each attempt. */
const FIRST_PAUSE_MS = 5;

export type TransactionUnit<T> = (connection: HeldConnection) => Promise<T>;

/** Decides whether a failed attempt is run again, beyond the deadlocks and lock waits always are. */
export type RetryPredicate = (error: Error) => boolean;

/**
 * How many attempts in all a failure allows the unit, or 0 when it is not run again. The server never
 * saw a unit that got no connection, so its failure is no answer of the engine to read.
 */
function Allowed(error: Error, retries: RetryPredicate): number {
  if (IsUnacquired(error)) {
    return 0;
  }
  const { kind } = GetDialect().errors.classify(error);
  if (kind === "deadlock" || kind === "lockWait") {
    return ATTEMPTS[kind];
  }
  return retries(error) ? ATTEMPTS.accepted : 0;
}

/**
 * A random pause below a bound that doubles with each attempt. Writers that deadlocked each other
 * would meet again if they ran again at once; a random pause sets them apart.
 */
function Pause(attempt: number): Promise<void> {
  const bound = Math.min(MAX_PAUSE_MS, FIRST_PAUSE_MS * 2 ** attempt);
  return new Promise((resolve) => {
    setTimeout(resolve, Math.random() * bound);
  });
}

/** What becomes of the connection of a unit that failed, once its transaction is rolled back. */
type AfterFailure = "reuse" | "close";

/**
 * Ends a failed attempt. A rollback that fails leaves the connection in a state nothing can trust,
 * so it is destroyed rather than returned to the pool.
 */
async function Abandon(
  connection: HeldConnection,
  after: AfterFailure,
): Promise<void> {
  try {
    await connection.rollback();
  } catch {
    connection.destroy();
    return;
  }
  if (after === "close") {
    connection.destroy();
  } else {
    connection.release();
  }
}

/** Runs a unit on a connection of its own, which a failure gives back through {@link Abandon}. */
async function OnOwnConnection<T>(
  unit: TransactionUnit<T>,
  after: AfterFailure,
): Promise<T> {
  const connection = await AcquireConnection();
  try {
    const result = await unit(connection);
    connection.release();
    return result;
  } catch (err) {
    await Abandon(connection, after);
    throw err;
  }
}

function Attempt<T>(
  unit: TransactionUnit<T>,
  isolation: Isolation,
  after: AfterFailure,
): Promise<T> {
  return OnOwnConnection(async (connection) => {
    await connection.begin(isolation);
    const result = await unit(connection);
    await connection.commit();
    return result;
  }, after);
}

const NEVER: RetryPredicate = () => false;

/**
 * Runs a write the server rolls back whole when it fails, and again after a deadlock, a lock wait
 * timeout or any failure `retries` accepts. A random pause comes first, and {@link ATTEMPTS} caps
 * the attempts by failure. Each attempt, numbered from 1, must read what it writes against, so that
 * running it twice converges on the same rows.
 */
export async function Rerunning<T>(
  write: (attempt: number) => Promise<T>,
  retries: RetryPredicate = NEVER,
  attempt = 1,
): Promise<T> {
  try {
    return await write(attempt);
  } catch (err) {
    if (err instanceof Error && attempt < Allowed(err, retries)) {
      await Pause(attempt);
      return Rerunning(write, retries, attempt + 1);
    }
    throw err;
  }
}

/**
 * Runs a write unit in one transaction at READ COMMITTED on a connection of its own, {@link Rerunning}
 * it. A connection lost while the unit runs rolls back what it wrote, on a table whose engine rolls
 * back.
 */
export function InTransaction<T>(
  unit: TransactionUnit<T>,
  retries: RetryPredicate = NEVER,
): Promise<T> {
  return Rerunning(() => Attempt(unit, "read-committed", "reuse"), retries);
}

/**
 * Runs one write alone, which the server commits as it ends, on a connection of its own,
 * {@link Rerunning} it. `level` goes first and sets the isolation of the next transaction. A write
 * refused before its transaction begins leaves that level to the next statement, and the rollback of
 * a failed attempt clears it. A write whose connection is lost while it runs may have been applied.
 */
export function InStatement(write: Sql, level: Sql): Promise<number> {
  return Rerunning(() =>
    OnOwnConnection(async (connection) => {
      await connection.apply(level);
      return connection.write(write);
    }, "reuse"),
  );
}

/**
 * Runs a unit once, in one transaction at the session's own isolation, on a connection of its own:
 * as its statement would run alone, with no retry, except that a failure the unit raises after
 * the statement wrote rolls back what it wrote, on a table whose engine rolls back. A unit that
 * changes settings of its session has a failed attempt's connection closed: a rollback keeps them.
 */
export function Atomically<T>(
  unit: TransactionUnit<T>,
  after: AfterFailure = "reuse",
): Promise<T> {
  return Attempt(unit, "session", after);
}
