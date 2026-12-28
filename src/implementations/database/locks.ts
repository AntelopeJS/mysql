import { setTimeout as delay } from "node:timers/promises";

import { Logger } from "../../logger";
import type { DdlFailure, Dialect, TableName } from "../../dialect";
import type { TransactionalDdl } from "../../dialect/ddl";
import {
  GetDialect,
  type HeldConnection,
  OnDedicatedConnection,
  type Row,
} from "../../connection";
import { Atomically } from "./transaction";

/**
 * How long a DDL statement waits for a metadata lock. Short on purpose: while an `ALTER` waits, every
 * later statement on its table queues behind it, so a wait that times out is retried instead.
 */
export const DDL_LOCK_WAIT_SECONDS = 5;

/** How long a phase pauses between two attempts at a convergence lock another session holds. */
const LOCK_RETRY_MS = 1000;

/** The pause before a table an index is being built on is tried again; it doubles up to the longest. */
const FIRST_CLAIM_PAUSE_MS = 10;
const LONGEST_CLAIM_PAUSE_MS = 500;

/** How many times a tables transaction runs again after the catalog beat it to an object it creates. */
const STALE_PLAN_RETRIES = 2;

/** How many times a step that timed out on a lock is tried before convergence gives up on it. */
export const LOCK_ATTEMPTS = 6;

const RETRY_BASE_MS = 100;

/** What convergence uses of the dedicated connection it runs its statements on, one at a time. */
export type ConvergenceSession = Pick<
  HeldConnection,
  "id" | "read" | "apply" | "write" | "interrupt" | "limit"
>;

/** What a failed statement means; anything thrown that is not an `Error` broke the session. */
export function FailureOf(cause: unknown): DdlFailure {
  return cause instanceof Error ? GetDialect().ddl.failure(cause) : "broken";
}

/** What a failure says. */
export function Describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Runs `work`, then `end`, however `work` ends. Where both fail, the answer says what `work` failed
 * with and has the failure of `end` as its cause. A caller finds a lost connection there, and takes
 * the answer for neither a step already done nor one to try again: what `end` takes back may still
 * be set on the session, so nothing more may run on it.
 */
export async function ThenEnd<T>(
  work: () => Promise<T>,
  end: () => Promise<Row[] | number>,
): Promise<T> {
  let result: T;
  try {
    result = await work();
  } catch (err) {
    await end().catch((cause: unknown) => {
      throw new Error(Describe(err), { cause });
    });
    throw err;
  }
  await end();
  return result;
}

/** The pause before attempt `attempt + 1` of a step that timed out on a lock. */
export function RetryDelayMs(attempt: number): number {
  return RETRY_BASE_MS * 2 ** attempt;
}

const queues = new Map<string, Promise<void>>();

/**
 * Runs `work` once every earlier call with the same key has settled. A process converging one
 * schema twice at once thus holds one connection for it, not one per waiter.
 */
function Serialized<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const result = previous.then(work);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) {
      queues.delete(key);
    }
  });
  return result;
}

/** A lock name for `purpose` in the connected database, which names it where named locks are server-wide. */
export async function LockName(
  session: Pick<ConvergenceSession, "read">,
  { catalog, session: locks }: Dialect,
  purpose: string,
  ...scope: readonly string[]
): Promise<string> {
  if (!catalog.readDatabase) {
    return locks.lockName(purpose, scope.join("/"));
  }
  const [row] = await session.read(catalog.readDatabase());
  const database = String(row?.get("name") ?? "");
  return locks.lockName(purpose, [database, ...scope].join("/"));
}

async function TakeLock(
  session: ConvergenceSession,
  name: string,
): Promise<boolean> {
  const [row] = await session.read(GetDialect().session.acquireLock(name));
  const acquired = row?.get("acquired");
  if (acquired === null || acquired === undefined) {
    throw new Error(`The server could not take the named lock '${name}'`);
  }
  return Number(acquired) === 1;
}

/** Bounds how long DDL waits for a lock, and not how long it runs: one statement may index a whole table. */
async function BoundWaits(
  session: ConvergenceSession,
  { ddl }: Dialect,
): Promise<void> {
  session.limit?.(0);
  await session.apply(ddl.lockWait(DDL_LOCK_WAIT_SECONDS));
}

/** Holds `name` on the session for `work`, with DDL waits bounded, then gives both back. */
async function Holding<T>(
  session: ConvergenceSession,
  name: string,
  work: () => Promise<T>,
): Promise<T> {
  const dialect = GetDialect();
  await BoundWaits(session, dialect);
  const result = await work();
  await session.apply(dialect.ddl.lockWait(undefined));
  await session.read(dialect.session.releaseLock(name));
  return result;
}

/** A convergence phase, which runs under a named lock of its own per schema. */
type Phase = "tables" | "indexes";

/** What a waiting phase says the other process is doing. */
const HOLDER_WORK: Record<Phase, string> = {
  tables: "converging the tables",
  indexes: "building the indexes",
};

/** What a phase tells the lock it runs under. */
export interface PhaseHooks {
  /** Runs on the session of each attempt at the lock, before the attempt tries it. */
  readonly opened?: (session: ConvergenceSession) => Promise<void>;
  /** Ends the phase before its next attempt, and cuts short the pause before it. */
  readonly stop?: AbortSignal;
  /**
   * Decides, once an attempt failed, whether the phase tries again, and pauses as long as it needs
   * first. The phase keeps its turn meanwhile, so a later call for the same schema still runs after
   * it.
   */
  readonly again?: (failed: FailedAttempt) => Promise<boolean>;
}

/** Why an attempt at a phase failed, and whether it had a connection the server ran its work on. */
export interface FailedAttempt {
  readonly cause: unknown;
  /** False when the pool could not hand out a connection, so the server ran none of the work. */
  readonly connected: boolean;
}

/** One attempt at a lock: what the work answered, or nothing while another session holds the lock. */
type Attempt<T> = { readonly result: T } | undefined;

/** Waits `ms`, or less once `stop` aborts. */
export async function PauseUnlessStopped(
  ms: number,
  stop: AbortSignal | undefined,
) {
  await delay(ms, undefined, { signal: stop }).catch(() => undefined);
}

/**
 * Runs a phase of a schema under the phase's named lock, which every process converging that
 * schema takes in turn. While another session holds it, the phase asks again every second, each
 * time on a pooled connection it gives back at once: the holder may work for minutes, and a phase
 * that kept a connection while it waited would take it from every query of the process. A holder
 * that dies releases the lock with its session.
 */
function WithPhaseLock<T>(
  phase: Phase,
  schemaKey: string,
  hooks: PhaseHooks,
  work: (session: ConvergenceSession, isFirst: boolean) => Promise<T>,
): Promise<T> {
  return Serialized(`${phase}:${schemaKey}`, async () => {
    let waited = false;
    for (let isFirst = true; ; isFirst = false) {
      if (hooks.stop?.aborted) {
        throw new Error(
          `Stopped before the ${phase} phase of '${schemaKey}' began`,
        );
      }
      let attempt: Attempt<T>;
      let connected = false;
      try {
        attempt = await OnDedicatedConnection(
          async (session): Promise<Attempt<T>> => {
            connected = true;
            await hooks.opened?.(session);
            const name = await LockName(
              session,
              GetDialect(),
              phase,
              schemaKey,
            );
            return (await TakeLock(session, name))
              ? {
                  result: await Holding(session, name, () =>
                    work(session, isFirst),
                  ),
                }
              : undefined;
          },
        );
      } catch (err) {
        if (await hooks.again?.({ cause: err, connected })) {
          continue;
        }
        throw err;
      }
      if (attempt) {
        return attempt.result;
      }
      if (!waited) {
        Logger.Info(
          `waiting for another process ${HOLDER_WORK[phase]} of schema '${schemaKey}'`,
        );
        waited = true;
      }
      await PauseUnlessStopped(LOCK_RETRY_MS, hooks.stop);
    }
  });
}

/** An index is being built on a table the phase has to alter, so the phase starts again later. */
class TableBeingIndexed extends Error {}

/**
 * Reserves the tables a tables phase is about to alter, before it changes anything: it runs again
 * from the start when an index is being built on one of them. Reserves nothing on an engine whose
 * DDL waits for an index build by itself.
 */
type ClaimTables = (tables: readonly TableName[]) => Promise<void>;

type TablesWork<T> = (
  session: ConvergenceSession,
  claim: ClaimTables,
) => Promise<T>;

/** Whether a statement of the phase, or what it was wrapped in, failed so. */
function HasFailed(
  dialect: Dialect,
  cause: unknown,
  failure: DdlFailure,
): boolean {
  return (
    cause instanceof Error &&
    (dialect.ddl.failure(cause) === failure ||
      HasFailed(dialect, cause.cause, failure))
  );
}

/**
 * Runs the tables phase in one transaction, which holds the schema's tables lock until it ends.
 *
 * It ends, and closes its connection, before it waits for an index build: any wait inside the
 * server may hold a snapshot the build waits for in turn. An object that something outside the lock
 * created since the plan was made aborts the transaction, so the phase plans again. So does a lock
 * the server let it wait for no longer, or took from it to end a deadlock, up to
 * {@link LOCK_ATTEMPTS} times.
 */
async function InTablesTransaction<T>(
  schemaKey: string,
  { lock, claim }: TransactionalDdl,
  work: TablesWork<T>,
): Promise<T> {
  const dialect = GetDialect();
  const attempt = () =>
    Atomically(async (session) => {
      await BoundWaits(session, dialect);
      await session.read(
        lock(await LockName(session, dialect, "tables", schemaKey)),
      );
      const result = await work(session, async (tables) => {
        if (tables.length === 0) {
          return;
        }
        const [row] = await session.read(claim(tables));
        if (Number(row?.get("acquired")) !== 1) {
          throw new TableBeingIndexed();
        }
      });
      await session.apply(dialect.ddl.lockWait(undefined));
      return result;
    }, "close");
  let pause = FIRST_CLAIM_PAUSE_MS;
  let stalePlans = 0;
  let lockWaits = 0;
  for (;;) {
    try {
      return await attempt();
    } catch (err) {
      if (err instanceof TableBeingIndexed) {
        await delay(pause);
        pause = Math.min(pause * 2, LONGEST_CLAIM_PAUSE_MS);
      } else if (
        stalePlans < STALE_PLAN_RETRIES &&
        HasFailed(dialect, err, "present")
      ) {
        stalePlans += 1;
      } else if (
        lockWaits + 1 < LOCK_ATTEMPTS &&
        HasFailed(dialect, err, "lockTimeout")
      ) {
        lockWaits += 1;
        await delay(RetryDelayMs(lockWaits));
      } else {
        throw err;
      }
    }
  }
}

/**
 * Runs the tables phase of a schema under its tables lock: the process that goes second reads the
 * catalog the first left, and finds nothing left to do.
 */
export async function WithTablesLock<T>(
  schemaKey: string,
  work: TablesWork<T>,
): Promise<T> {
  const { transactional } = GetDialect().ddl;
  return transactional
    ? InTablesTransaction(schemaKey, transactional, work)
    : WithPhaseLock("tables", schemaKey, {}, (session) =>
        work(session, () => Promise.resolve()),
      );
}

/**
 * Runs the index phase of a schema under its indexes lock. The holder builds the schema's indexes
 * from its own plan, which may lack some of this one's, so this phase runs once it is done and finds
 * left only what that plan did not build. A write that waits for the phase therefore waits for the
 * other build too. `work` is told whether this is the phase's first try at the lock: on a later one,
 * another process may have run a newer definition's phase meanwhile.
 */
export function WithIndexesLock<T>(
  schemaKey: string,
  hooks: PhaseHooks,
  work: (session: ConvergenceSession, isFirst: boolean) => Promise<T>,
): Promise<T> {
  return WithPhaseLock("indexes", schemaKey, hooks, work);
}

/** Stops whatever statement `session` is running, from a pooled connection where the session cannot be asked. */
export async function Interrupt(session: ConvergenceSession): Promise<void> {
  const { killQuery } = GetDialect().ddl;
  if (session.interrupt) {
    session.interrupt();
  } else if (killQuery) {
    await OnDedicatedConnection((pooled) =>
      pooled.apply(killQuery(session.id)),
    );
  }
}
