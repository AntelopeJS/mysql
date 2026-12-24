import type { HeldConnection, Row, RowStream } from "../../../driver";
import { Bind, type Bound, type Sql } from "../../../statement";
import { DEADLOCK_VICTIM, ServerNumberOf } from "../errors";
import { SPELLING } from "../spelling";
import type { Client } from "./client";
import { type Answer, RequestedRows, Run } from "./requests";

/** What every connection of one pool shares. */
export interface Shared {
  readonly statementTimeoutMs: number;
  /**
   * Whether a read outside a transaction asks for a snapshot, so that it neither waits for an open
   * write nor holds one off. The database answers one where it is told to keep the rows' versions.
   */
  readonly readsSnapshots: boolean;
  /** Told once a commit of this process is done. */
  readonly committed: () => void;
}

/** The level lasts as long as the text it stands in, so the session keeps its own. */
const SNAPSHOT = "SET TRANSACTION ISOLATION LEVEL SNAPSHOT; ";

/** Has the server compile the text that follows and run none of it. */
const COMPILED_ONLY = "SET NOEXEC ON; ";

/** A statement of the module that starts so changes nothing. */
const READS = /^\s*(?:SELECT|WITH|DECLARE @frontier)\b/i;

/** A batch of a write that takes turns, which the module runs again itself, after a pause. */
const TAKES_TURNS = /^SET (?:LOCK_TIMEOUT \d+; SET )?DEADLOCK_PRIORITY /;

const BEGIN: Bound = { sql: "BEGIN TRANSACTION", args: [] };
const COMMIT: Bound = { sql: "COMMIT TRANSACTION", args: [] };
/** The server has ended the transaction itself after some failures, such as a deadlock. */
const ROLLBACK: Bound = {
  sql: "IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION",
  args: [],
};

/**
 * What the server fails a statement with for a table that convergence is changing: a snapshot older
 * than its definition, and a wait for its definition that closes a circle with the build of an index.
 */
const UNSETTLED: ReadonlySet<number | undefined> = new Set([
  3961,
  DEADLOCK_VICTIM,
]);
const MOST_ATTEMPTS = 5;

/** Runs a statement again that the server undid whole, which it does to one of two that deadlock. */
async function OnSettledTables<T>(run: () => Promise<T>): Promise<T> {
  for (let left = MOST_ATTEMPTS; ; left -= 1) {
    try {
      return await run();
    } catch (error) {
      const isUnsettled =
        error instanceof Error && UNSETTLED.has(ServerNumberOf(error));
      if (left === 1 || !isUnsettled) {
        throw error;
      }
    }
  }
}

/** A connection its caller holds. */
export class SqlServerConnection implements HeldConnection {
  public readonly id: number;
  #timeoutMs: number;

  public constructor(
    private readonly client: Client,
    private readonly shared: Shared,
    /** Gives the client back, or closes it where something may still be open on it. */
    private readonly give: (isUsable: boolean) => void,
  ) {
    this.id = client.id;
    this.#timeoutMs = shared.statementTimeoutMs;
  }

  /** The server says so with each answer, whichever statement began or ended the transaction. */
  get #isInTransaction(): boolean {
    return this.client.native.inTransaction;
  }

  public async read(statement: Sql): Promise<Row[]> {
    const bound = Bind(statement, SPELLING);
    const { rows } = READS.test(bound.sql)
      ? await this.#alone(() => this.#run(this.#snapshot(bound)))
      : await this.#changing(this.#alone(() => this.#run(bound)));
    return rows;
  }

  public async write(statement: Sql): Promise<number> {
    const bound = Bind(statement, SPELLING);
    const run = () => this.#run(bound);
    const { count } = await this.#changing(
      TAKES_TURNS.test(bound.sql) ? run() : this.#alone(run),
    );
    return count;
  }

  public async apply(statement: Sql): Promise<number> {
    const bound = Bind(statement, SPELLING);
    const { count } = await this.#changing(
      this.#run(bound, bound.args.length === 0),
    );
    return count;
  }

  public async prepares(statement: Sql): Promise<boolean> {
    const { sql: text, args } = Bind(statement, SPELLING);
    try {
      await this.#run({ sql: `${COMPILED_ONLY}${text}`, args });
      return true;
    } catch (error) {
      if (error instanceof Error && ServerNumberOf(error) !== undefined) {
        return false;
      }
      throw error;
    }
  }

  public async begin(): Promise<void> {
    await this.#run(BEGIN, true);
  }

  public async commit(): Promise<void> {
    await this.#changing(this.#run(COMMIT, true));
  }

  public async rollback(): Promise<void> {
    await this.#run(ROLLBACK, true);
  }

  public async stream(statement: Sql, batchSize: number): Promise<RowStream> {
    const bound = this.#snapshot(Bind(statement, SPELLING));
    try {
      const rows = await this.#alone(async () => {
        const asked = new RequestedRows(this.client.native, bound, batchSize);
        await asked.open();
        return asked;
      });
      return this.#streamOf(rows);
    } catch (error) {
      this.give(this.client.isOpen);
      throw error;
    }
  }

  public limit(timeoutMs: number): void {
    this.#timeoutMs = timeoutMs;
  }

  public interrupt(): void {
    this.client.native.cancel();
  }

  public release(): void {
    this.give(!this.#isInTransaction);
  }

  public destroy(): void {
    this.give(false);
  }

  #streamOf(rows: RequestedRows): RowStream {
    let isClosed = false;
    return {
      next: (count) => rows.next(count),
      close: async () => {
        if (!isClosed) {
          isClosed = true;
          await rows.end();
          this.give(this.client.isOpen);
        }
      },
    };
  }

  /** Runs a statement, again where it was one transaction by itself and the server undid it. */
  #alone<T>(run: () => Promise<T>): Promise<T> {
    return this.#isInTransaction ? run() : OnSettledTables(run);
  }

  /** The read as of one moment, where it is the only statement of its transaction. */
  #snapshot({ sql: text, args }: Bound): Bound {
    return this.shared.readsSnapshots && !this.#isInTransaction
      ? { sql: `${SNAPSHOT}${text}`, args }
      : { sql: text, args };
  }

  #run(bound: Bound, isBatch = false): Promise<Answer> {
    return Run(this.client.native, bound, {
      isBatch,
      timeoutMs: this.#timeoutMs,
    });
  }

  /** Outside a transaction, the server commits a statement before it answers. */
  async #changing(answer: Promise<Answer>): Promise<Answer> {
    const answered = await answer;
    if (!this.#isInTransaction) {
      this.shared.committed();
    }
    return answered;
  }
}
