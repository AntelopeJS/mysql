import { setTimeout as sleep } from "node:timers/promises";

import type { HeldConnection, Row, RowStream } from "../../../driver";
import { Bind, type Bound, type Sql } from "../../../statement";
import { IsBusy } from "../errors";
import { RestartMatching } from "../match";
import { SPELLING } from "../spelling";
import type { Handle } from "./handle";
import type { Turn, WriteQueue } from "./write-queue";

const FIRST_PAUSE_MS = 1;
const LARGEST_PAUSE_MS = 50;

/** What every connection to one database shares. */
export interface Shared {
  readonly writes: WriteQueue;
  readonly lockTimeoutMs: number;
  /** Whether one handle serves every connection, so a reader waits for the transaction that is open. */
  readonly isSingle: boolean;
  /** Told once a commit of this process is done. */
  readonly committed: () => void;
}

/**
 * Runs a call again while another process writes, up to the lock timeout. SQLite has no queue
 * between processes, so each waits a random time below a bound that doubles.
 */
export async function Unblocked<T>(
  call: () => T,
  timeoutMs: number,
): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  for (
    let bound = FIRST_PAUSE_MS;
    ;
    bound = Math.min(bound * 2, LARGEST_PAUSE_MS)
  ) {
    try {
      return call();
    } catch (error) {
      const isLast = performance.now() >= deadline;
      if (isLast || !(error instanceof Error) || !IsBusy(error)) {
        throw error;
      }
    }
    await sleep(Math.random() * bound);
  }
}

/** Runs one write outside a transaction: SQLite commits it before it answers. */
async function WriteAlone<T>(shared: Shared, call: () => T): Promise<T> {
  const turn = await shared.writes.take();
  try {
    const answer = await Unblocked(call, shared.lockTimeoutMs);
    shared.committed();
    return answer;
  } finally {
    turn();
  }
}

/** Runs one read outside a transaction, after the one that is open where they share a handle. */
async function ReadAlone<T>(shared: Shared, call: () => T): Promise<T> {
  if (!shared.isSingle || !shared.writes.isTaken) {
    return Unblocked(call, shared.lockTimeoutMs);
  }
  const turn = await shared.writes.take();
  try {
    return call();
  } finally {
    turn();
  }
}

/** A statement of the module that starts so changes nothing: its writes put no `WITH` first. */
const READS = /^\s*(?:SELECT|WITH|EXPLAIN|PRAGMA)\b/i;

const BEGIN: Bound = { sql: "BEGIN IMMEDIATE", args: [] };
const COMMIT: Bound = { sql: "COMMIT", args: [] };
const ROLLBACK: Bound = { sql: "ROLLBACK", args: [] };

/** Runs one statement outside a transaction. */
export function RunAlone<T>(
  shared: Shared,
  bound: Bound,
  call: (bound: Bound) => T,
): Promise<T> {
  return READS.test(bound.sql)
    ? ReadAlone(shared, () => call(bound))
    : WriteAlone(shared, () => call(bound));
}

/** Rows read a batch at a time off a statement that holds its snapshot until it is closed. */
class IteratedRows implements RowStream {
  #isOpen = true;

  public constructor(
    private readonly rows: Iterator<Row>,
    private readonly give: () => void,
  ) {}

  public next(count: number): Promise<Row[]> {
    RestartMatching();
    const batch: Row[] = [];
    while (batch.length < count) {
      const step = this.rows.next();
      if (step.done) {
        break;
      }
      batch.push(step.value);
    }
    return Promise.resolve(batch);
  }

  public close(): Promise<void> {
    if (this.#isOpen) {
      this.#isOpen = false;
      try {
        this.rows.return?.();
      } finally {
        this.give();
      }
    }
    return Promise.resolve();
  }
}

let opened = 0;

/** A connection its caller holds. Its transaction takes the process's turn at writing as it begins. */
export class SqliteConnection implements HeldConnection {
  public readonly id = (opened += 1);
  #turn?: Turn;

  public constructor(
    private readonly handle: Handle,
    private readonly shared: Shared,
    /** Gives the handle back, or closes it where something may still be open on it. */
    private readonly give: (isUsable: boolean) => void,
  ) {}

  public read(statement: Sql): Promise<Row[]> {
    return this.#run(statement, (bound) => this.handle.rows(bound));
  }

  public write(statement: Sql): Promise<number> {
    return this.#run(statement, (bound) => this.handle.run(bound));
  }

  public apply(statement: Sql): Promise<number> {
    return this.write(statement);
  }

  public prepares(statement: Sql): Promise<boolean> {
    return Promise.resolve(this.handle.prepares(Bind(statement, SPELLING)));
  }

  /** Every transaction writes, and one that took the write lock late could be refused its commit. */
  public async begin(): Promise<void> {
    const turn = await this.shared.writes.take();
    try {
      await Unblocked(() => this.handle.run(BEGIN), this.shared.lockTimeoutMs);
      this.#turn = turn;
    } catch (error) {
      turn();
      throw error;
    }
  }

  public async commit(): Promise<void> {
    await Unblocked(() => this.handle.run(COMMIT), this.shared.lockTimeoutMs);
    this.#end();
    this.shared.committed();
  }

  public rollback(): Promise<void> {
    this.#rollBack();
    return Promise.resolve();
  }

  public async stream(statement: Sql): Promise<RowStream> {
    const { isSingle, lockTimeoutMs } = this.shared;
    const bound = Bind(statement, SPELLING);
    try {
      const rows = isSingle
        ? (await this.read(statement)).values()
        : await Unblocked(() => this.handle.iterate(bound), lockTimeoutMs);
      return new IteratedRows(rows, () => this.give(true));
    } catch (error) {
      this.give(true);
      throw error;
    }
  }

  public release(): void {
    this.give(true);
  }

  public destroy(): void {
    try {
      if (this.#turn) {
        this.#rollBack();
      }
    } finally {
      this.give(false);
    }
  }

  #rollBack(): void {
    try {
      if (this.handle.isInTransaction) {
        this.handle.run(ROLLBACK);
      }
    } finally {
      this.#end();
    }
  }

  #end(): void {
    this.#turn?.();
    this.#turn = undefined;
  }

  #run<T>(statement: Sql, call: (bound: Bound) => T): Promise<T> {
    const bound = Bind(statement, SPELLING);
    return this.#turn
      ? Promise.try(call, bound)
      : RunAlone(this.shared, bound, call);
  }
}
