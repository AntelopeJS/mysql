import type { Measure } from "@antelopejs/interface-database-catalog";

import {
  AcquireConnection,
  GetDialect,
  type HeldConnection,
  type Row,
} from "../../connection";
import type { Sql } from "../../statement";

const DEFAULT_STATEMENT_TIMEOUT_MS = 5000;

let statementTimeoutMs = DEFAULT_STATEMENT_TIMEOUT_MS;

/**
 * Overrides the per-measure statement timeout, for the suite that proves a slow measure answers
 * `timeout`; no configuration reaches it.
 */
export function SetMeasureTimeoutForTests(ms?: number): void {
  statementTimeoutMs = ms ?? DEFAULT_STATEMENT_TIMEOUT_MS;
}

/** One read-only transaction, its statements each answered as a measure that may fail alone. */
export interface MeasureSession {
  measure(statement: Sql): Promise<Measure<Row[]>>;
}

/**
 * A measure's failure is answered, and the next measure runs in the same transaction: behind a
 * savepoint where a failed statement would end it.
 */
function SessionOver(connection: HeldConnection): MeasureSession {
  const { savepoint } = GetDialect().external.measures;
  return {
    async measure(statement) {
      if (savepoint) {
        await connection.apply(savepoint.open);
      }
      try {
        const value = await connection.read(statement);
        if (savepoint) {
          await connection.apply(savepoint.release);
        }
        return { status: "ok", value };
      } catch (error) {
        if (savepoint) {
          await connection.apply(savepoint.rollback);
        }
        if (!(error instanceof Error)) {
          throw error;
        }
        const failure = GetDialect().external.measures.failure(error);
        return failure.timeout
          ? { status: "timeout" }
          : { status: "error", code: failure.code };
      }
    },
  };
}

let queue: Promise<unknown> = Promise.resolve();

/** Runs one call at a time in the process, so profiling never fans out over the client's pool. */
function Serialized<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * Runs `work` in a `READ ONLY` transaction whose reads stop after the statement timeout and wait
 * at most a second for a lock, and rolls it back: nothing it does can write, whatever the connected
 * account may, and nothing waits on the client's locks for long. A connection whose session keeps
 * the timeouts set for the work is closed rather than returned to the pool, and so is one that
 * could not roll back.
 */
export function WithMeasures<T>(
  work: (session: MeasureSession) => Promise<T>,
): Promise<T> {
  return Serialized(async () => {
    const { measures } = GetDialect().external;
    const connection = await AcquireConnection();
    try {
      for (const statement of measures.open(statementTimeoutMs)) {
        await connection.apply(statement);
      }
      connection.limit?.(statementTimeoutMs);
      return await work(SessionOver(connection));
    } finally {
      connection.limit?.(0);
      const closed = await connection.apply(measures.close).then(
        () => true,
        () => false,
      );
      if (closed && measures.restores) {
        connection.release();
      } else {
        connection.destroy();
      }
    }
  });
}

/** The first row of a measure, or the measure's failure. */
export function FirstRow<R>(
  measured: Measure<Row[]>,
  read: (row: Row) => R,
): Measure<R> {
  if (measured.status !== "ok") {
    return measured;
  }
  return { status: "ok", value: read(measured.value[0]) };
}

export function Mapped<T, R>(
  measured: Measure<T>,
  read: (value: T) => R,
): Measure<R> {
  return measured.status === "ok"
    ? { status: "ok", value: read(measured.value) }
    : measured;
}

export function ValueOf<T>(measured: Measure<T> | undefined): T | undefined {
  return measured?.status === "ok" ? measured.value : undefined;
}

/** A cell read as a number: the server answers counts and sums as text past 32 bits. */
export function NumberOf(row: Row | undefined, column: string): number | null {
  const cell = row?.get(column);
  return cell === null || cell === undefined ? null : Number(cell);
}

/** Runs `work` over `items` one after another, never two statements at once. */
export async function Sequentially<T, R>(
  items: readonly T[],
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (const item of items) {
    results.push(await work(item));
  }
  return results;
}
