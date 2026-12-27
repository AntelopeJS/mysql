import {
  DatabaseError,
  type Pool,
  type PoolClient,
  type QueryResult,
  type QueryResultRow,
} from "pg";

import { Logger } from "../../../logger";
import {
  type HeldConnection,
  type Isolation,
  ClientRow,
  type Row,
  type RowStream,
  type StatementRunner,
} from "../../../driver";
import { Bind, type Sql, sql } from "../../../statement";
import { SPELLING } from "../spelling";
import { OpenRowStream } from "./row-stream";
import { PreparesOn, ReadRows, Run } from "./statements";

declare module "pg" {
  interface ClientBase {
    /** The server's process for the session, which it names as the connection opens. */
    readonly processID: number | null;
  }
}

const CONNECTION_ERROR = "error";

const DISK_FULL = "53100";

const SHARED_MEMORY_SOURCE = "dsm_impl.c";

/** A plan the session cached, as a function's is, keeps the workers it was made with until discarded. */
const WITHOUT_WORKERS = sql`SET LOCAL max_parallel_workers_per_gather = 0; DISCARD PLANS`;

const BEGIN: Record<Isolation, Sql> = {
  "read-committed": sql`BEGIN ISOLATION LEVEL READ COMMITTED`,
  session: sql`BEGIN`,
};

function ReportHeldFailure(err: Error): void {
  Logger.Warn(
    "a pooled PostgreSQL connection failed while it was checked out",
    err,
  );
}

/**
 * Whether the server had no shared memory left for a statement's parallel workers. A full disk has
 * the same SQLSTATE; the source file tells them apart, as `lc_messages` translates the message.
 */
function IsSharedMemoryFull(err: DatabaseError): boolean {
  return err.code === DISK_FULL && err.file === SHARED_MEMORY_SOURCE;
}

/**
 * A client checked out of the pool, whose session the pool pinned as it connected.
 *
 * `pg-pool` takes its own `error` listener off a client it lends, and an `error` event with no
 * listener ends the process: a cursor's client, idle in its transaction, gets one from a failover,
 * `idle_in_transaction_session_timeout` or `pg_terminate_backend`. So each checkout carries a
 * listener of its own, taken off as the client is given back. Logging is the whole handling, since
 * the holder's next statement fails.
 */
export class PostgresConnection implements HeldConnection {
  #isBusy = false;

  public constructor(private readonly native: PoolClient) {
    native.on(CONNECTION_ERROR, ReportHeldFailure);
  }

  /**
   * Awaits a statement's answer, noting one the client gave up on, as `query_timeout` has it do. The
   * server may still run it, and the client sends the next one once it is done, so it leaves the pool.
   */
  async #answered<T>(answer: Promise<T>): Promise<T> {
    try {
      return await answer;
    } catch (err) {
      this.#isBusy ||= !(err instanceof DatabaseError);
      throw err;
    }
  }

  public get id(): number {
    return this.native.processID ?? 0;
  }

  /**
   * Reads a statement, and once more without parallel workers where the server had no shared memory
   * for them. Inside a transaction the error stands: it has already aborted the transaction.
   */
  public async read(statement: Sql): Promise<Row[]> {
    try {
      return await this.#answered(ReadRows(this.native, statement));
    } catch (err) {
      if (
        this.native.getTransactionStatus() !== "I" ||
        !(err instanceof DatabaseError && IsSharedMemoryFull(err))
      ) {
        throw err;
      }
      return this.readWithoutWorkers(statement);
    }
  }

  /**
   * Reads a statement in a transaction of its own that takes no parallel worker. Ending the
   * transaction puts the server's setting back, whether the statement answered or not.
   */
  public async readWithoutWorkers(statement: Sql): Promise<Row[]> {
    try {
      await this.begin("session");
      await this.apply(WITHOUT_WORKERS);
      return await this.#answered(ReadRows(this.native, statement));
    } finally {
      await this.commit().catch(() => undefined);
    }
  }

  public async write(statement: Sql): Promise<number> {
    const { rowCount } = await this.#answered(Run(this.native, statement));
    return rowCount ?? 0;
  }

  public apply(statement: Sql): Promise<number> {
    return this.write(statement);
  }

  public prepares(statement: Sql): Promise<boolean> {
    return this.#answered(PreparesOn(this.native, statement));
  }

  public async begin(isolation: Isolation): Promise<void> {
    await this.apply(BEGIN[isolation]);
  }

  public async commit(): Promise<void> {
    await this.apply(sql`COMMIT`);
  }

  public async rollback(): Promise<void> {
    await this.apply(sql`ROLLBACK`);
  }

  public stream(statement: Sql): Promise<RowStream> {
    return OpenRowStream(this, statement);
  }

  public release(): void {
    this.native.off(CONNECTION_ERROR, ReportHeldFailure);
    this.native.release(this.#isBusy);
  }

  public destroy(): void {
    this.native.off(CONNECTION_ERROR, ReportHeldFailure);
    this.native.release(true);
  }
}

/** Runs one statement on the next client of the pool, which goes back as soon as the server answered. */
function OnNextClient<T>(
  pool: Pool,
  statement: Sql,
  answer: (result: QueryResult<QueryResultRow>) => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const bound = Bind(statement, SPELLING);
    pool.connect((refused, client) => {
      if (!client) {
        reject(refused);
        return;
      }
      client.on(CONNECTION_ERROR, ReportHeldFailure);
      client.query<QueryResultRow>(bound.sql, bound.args, (failed, result) => {
        client.off(CONNECTION_ERROR, ReportHeldFailure);
        client.release(
          failed instanceof Error && !(failed instanceof DatabaseError),
        );
        if (failed) {
          reject(failed);
        } else {
          resolve(answer(result));
        }
      });
    });
  });
}

/** {@link Driver.idle} over a pool: a client is idle for a caller while more are idle than callers wait. */
export function IdleClients(pool: Pool): () => StatementRunner | undefined {
  const runner: StatementRunner = {
    read: (statement) =>
      OnNextClient(pool, statement, ({ rows }) =>
        rows.map((row) => new ClientRow(row)),
      ).catch(async (err: unknown) => {
        if (!(err instanceof DatabaseError && IsSharedMemoryFull(err))) {
          throw err;
        }
        const connection = new PostgresConnection(await pool.connect());
        try {
          return await connection.readWithoutWorkers(statement);
        } finally {
          connection.release();
        }
      }),
    write: (statement) =>
      OnNextClient(pool, statement, ({ rowCount }) => rowCount ?? 0),
  };
  return () => (pool.idleCount > pool.waitingCount ? runner : undefined);
}
