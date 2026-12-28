import { AsyncLocalStorage } from "node:async_hooks";

import { Logger } from "./logger";
import type { Sql } from "./statement";
import { ANY_ENGINE, DIALECTS, type Dialect } from "./dialect";
import type { DriverModule } from "./dialect/families";
import type { Driver, Heard, HeldConnection, Row } from "./driver";
import {
  ClearOptions,
  GetOptions,
  IsCatalogEnabled,
  IsExternal,
  type Options,
  type ResolvedOptions,
  SetOptions,
} from "./config";

export type { HeldConnection, Row } from "./driver";

const NOT_CONSTRUCTED = "construct() has not run yet";

const CONNECTED = "connected to";

const DISCONNECTED = "disconnected from";

const SLOW_ACQUIRE_MS = 10_000;

/**
 * Says what a caller that is merely blocked cannot say for itself, since the wait has no deadline.
 *
 * A client library queues an acquisition once the pool is full and otherwise opens a new connection,
 * so this one wait covers both a pool held by cursors still being iterated and a server that is not
 * answering; nothing here can tell those apart, so it names the symptom only.
 */
function SlowAcquire({ dialect, poolAdvice }: Driver): string {
  return `no ${dialect.name} connection has become available in ${SLOW_ACQUIRE_MS} ms: either every pooled connection is checked out (a cursor holds one for as long as it is iterated) or a new connection is not being answered. ${poolAdvice}`;
}

let driver: Driver | undefined;
let generation = 0;
let isEnding = false;
let connectFailure: string | undefined;
/** How many callers wait for a connection, and whether a warning said so since one began to. */
let waiting = 0;
let isWarned = false;

/**
 * The engine the connection's messages name: the one the open pool serves, the configured one while
 * it has not answered, and {@link ANY_ENGINE} when neither is known.
 */
let engineName = ANY_ENGINE;

export type BeforeDisconnect = () => void | PromiseLike<void>;

export type PoolTeardown = () => Promise<void>;

const beforeDisconnect = new Set<BeforeDisconnect>();

/** Turns a callback's synchronous throw into a rejection, which is all `allSettled` can absorb. */
async function Invoke(callback: BeforeDisconnect) {
  return callback();
}

/**
 * Whether a failed first connection is kept as the instance's state rather than failing construct:
 * an external instance whose catalog answers, which is development work on someone else's database.
 */
async function ToleratesConnectFailure(): Promise<boolean> {
  return IsExternal() && (await IsCatalogEnabled());
}

/**
 * Loads the client library of the configured engine, and only that one. Settings it cannot use fail
 * construct whatever the instance tolerates of a server.
 */
async function Load({
  family,
  url,
  pool,
}: ResolvedOptions): Promise<DriverModule> {
  try {
    const client = await family.load();
    client.AssertUsable?.(url, pool);
    return client;
  } catch (err) {
    ClearOptions();
    throw err;
  }
}

/**
 * Opens the connection pool of the configured engine, settles the dialect and verifies the server
 * is reachable.
 *
 * Called before any interface is implemented so no query can observe a half-initialized pool.
 *
 * A failed verification fails construct, except on an external instance whose catalog answers:
 * there the pool is ended, the options are kept, and the failure, worded for a person, becomes the
 * reason every later call is refused. Nothing retries; the project's next reload constructs again.
 */
export async function Connect(options?: Options) {
  await Disconnect();
  const resolved = SetOptions(options);
  const client = await Load(resolved);
  engineName =
    resolved.dialect === "auto"
      ? resolved.family.name
      : DIALECTS[resolved.dialect].name;
  let opened: Driver;
  try {
    opened = await client.Open(resolved, resolved.family.name);
  } catch (err) {
    if (err instanceof Error && (await ToleratesConnectFailure())) {
      connectFailure = resolved.family.describeConnectFailure(
        err,
        resolved.url,
      );
      Logger.Warn(
        `could not connect to ${engineName}; the instance starts without a connection and refuses every call until the project reloads`,
        connectFailure,
      );
      return;
    }
    engineName = ANY_ENGINE;
    ClearOptions();
    throw err;
  }
  generation += 1;
  driver = opened;
  engineName = opened.dialect.name;
  Logger.Info(`${CONNECTED} ${engineName}`);
}

/**
 * Registers a callback to be settled before the pool is ended, and answers a function that
 * withdraws it again.
 *
 * Anything holding a connection past a single statement, which is what a cursor's stream or a
 * named lock does, has to give it back before the pool closes: ending a pool waits for whatever a
 * connection is still running. The holders sit below this module and import from it, so the
 * dependency is inverted through this registry rather than spelled as an import back.
 *
 * A registration outlives a `Connect`/`Disconnect` cycle: a module that registers at load time is
 * still registered after a reconnect.
 */
export function RegisterBeforeDisconnect(callback: BeforeDisconnect) {
  beforeDisconnect.add(callback);
  return () => {
    beforeDisconnect.delete(callback);
  };
}

/**
 * Settles every registered callback, then runs `endPool`.
 *
 * A callback that throws or rejects must not keep the pool open, so the outcomes are settled and
 * discarded rather than raced. `Disconnect` is its only production caller; it is a seam because a
 * spec cannot drive `Disconnect` without replacing the pool a live adapter in the same process is
 * querying through.
 */
export async function SettleBeforeDisconnect(endPool: PoolTeardown) {
  await Promise.allSettled([...beforeDisconnect].map(Invoke));
  await endPool();
}

async function EndPool() {
  const current = driver;
  driver = undefined;
  isEnding = false;
  engineName = ANY_ENGINE;
  connectFailure = undefined;
  ClearOptions();
  if (current) {
    await current.end();
    Logger.Info(`${DISCONNECTED} ${current.dialect.name}`);
  }
}

/**
 * Settles every `RegisterBeforeDisconnect` callback, then ends the pool and forgets the options. The
 * pool counts as ending from the call on, so work that would start on it meanwhile does not.
 */
export async function Disconnect() {
  isEnding = true;
  await SettleBeforeDisconnect(EndPool);
}

/** The driver the running statement uses in place of the pool of `url`; see {@link OnDriver}. */
const elsewhere = new AsyncLocalStorage<Driver>();

/** The driver a statement runs on here, or nothing while no pool is open. */
function CurrentDriver(): Driver | undefined {
  return elsewhere.getStore() ?? driver;
}

/**
 * Runs `work` so that each statement it runs, and the dialect it is written in, are those of
 * another database's driver.
 */
export function OnDriver<T>(other: Driver, work: () => Promise<T>): Promise<T> {
  return elsewhere.run(other, work);
}

/**
 * Opens a pool on another database of the server of `url`, with the account and the settings of the
 * configured one. The caller ends it.
 */
export async function OpenDatabase(database: string): Promise<Driver> {
  const options = GetOptions();
  const { family } = options;
  const { databases } = family;
  if (databases?.kind !== "apart") {
    throw new Error(`${family.name} opens no other database by its URL`);
  }
  const target = databases.at(options, database);
  const client = await family.load();
  try {
    return await client.Open(target, family.name);
  } catch (err) {
    throw err instanceof Error
      ? new Error(
          `database '${database}' could not be opened: ${family.describeConnectFailure(err, target.url)}`,
          { cause: err },
        )
      : err;
  }
}

function GetDriver(): Driver {
  const driver = CurrentDriver();
  if (!driver) {
    throw new Error(
      `${engineName} adapter is not connected: ${connectFailure ?? NOT_CONSTRUCTED}`,
    );
  }
  return driver;
}

/** Refuses with why there is no connection, when there is none; an external catalog's guard. */
export function AssertConnected(): void {
  GetDriver();
}

/**
 * Which pool is open: a number every `Connect` that opens one raises, so work started on an earlier
 * pool can tell it ran on one that has since ended. None while no pool is open.
 */
export function PoolGeneration(): number | undefined {
  return driver ? generation : undefined;
}

/** Whether `Disconnect` is settling the `RegisterBeforeDisconnect` callbacks, on a pool still open. */
export function IsDisconnecting(): boolean {
  return isEnding;
}

/**
 * Whether no pool is open, or `Disconnect` is ending the open one, so work started now cannot
 * finish on it.
 */
export function IsPoolEnding(): boolean {
  return !driver || isEnding;
}

/** The dialect of the connected server, or a refusal with why there is none. */
export function GetDialect(): Dialect {
  return GetDriver().dialect;
}

/** Warns once per episode of waiting, which lasts for as long as any caller waits. */
function WarnSlowAcquire(waited: Driver) {
  if (isWarned) {
    return;
  }
  isWarned = true;
  Logger.Warn(SlowAcquire(waited));
}

/** The failures to hand out a connection, which ran no statement. */
const unacquired = new WeakSet<Error>();

/** Whether a failure is that no connection could be had: the database ran nothing to refuse. */
export function IsUnacquired(failure: Error): boolean {
  return unacquired.has(failure);
}

/**
 * Takes a connection out of the pool for the caller to own; the caller releases it.
 *
 * For a session that outlives one statement: a cursor's stream, a named lock, a transaction. The
 * wait for a connection has no deadline, which is legitimate while cursors hold the pool, but a
 * caller blocked inside it can say nothing about why, which is what {@link SlowAcquire} is for. One
 * line per episode, not per caller; the timer is `unref`'d and cleared however the wait settles.
 */
export async function AcquireConnection(): Promise<HeldConnection> {
  const current = GetDriver();
  const slow = setTimeout(WarnSlowAcquire, SLOW_ACQUIRE_MS, current);
  slow.unref();
  waiting += 1;
  try {
    return await current.acquire();
  } catch (err) {
    if (err instanceof Error) {
      unacquired.add(err);
    }
    throw err;
  } finally {
    clearTimeout(slow);
    waiting -= 1;
    if (waiting === 0) {
      isWarned = false;
    }
  }
}

/** Runs one statement on a pooled connection taken for it alone. */
async function OnPooled<T>(
  run: (connection: HeldConnection) => Promise<T>,
): Promise<T> {
  const connection = await AcquireConnection();
  try {
    return await run(connection);
  } finally {
    connection.release();
  }
}

/**
 * Runs `work` on a connection of its own. A failure destroys the connection rather than returning it
 * to the pool, which ends its session and with it every named lock and setting the work left on it.
 */
export async function OnDedicatedConnection<T>(
  work: (connection: HeldConnection) => Promise<T>,
): Promise<T> {
  const connection = await AcquireConnection();
  try {
    const result = await work(connection);
    connection.release();
    return result;
  } catch (err) {
    connection.destroy();
    throw err;
  }
}

/** {@link HeldConnection.read} on a pooled connection. */
export function Read(statement: Sql): Promise<Row[]> {
  const idle = CurrentDriver()?.idle?.();
  return idle
    ? idle.read(statement)
    : OnPooled((connection) => connection.read(statement));
}

/** {@link HeldConnection.write} on a pooled connection. */
export function Write(statement: Sql): Promise<number> {
  const idle = CurrentDriver()?.idle?.();
  return idle
    ? idle.write(statement)
    : OnPooled((connection) => connection.write(statement));
}

/** {@link Driver.listen} on the connected server. */
export function Listen(
  channel: string,
  heard: Heard,
): Promise<() => Promise<void>> {
  const { dialect, listen } = GetDriver();
  if (!listen) {
    throw new Error(`${dialect.name} announces no changes to listen for`);
  }
  return listen(channel, heard);
}

/** {@link HeldConnection.prepares} on a pooled connection. */
export function Prepares(statement: Sql): Promise<boolean> {
  return OnPooled((connection) => connection.prepares(statement));
}

export function GetSchemaPrefix() {
  return GetOptions().schemaPrefix;
}
