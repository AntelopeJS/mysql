import {
  Connection,
  DatabaseError,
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
import type { Clients } from "./clients";
import { OpenRowStream } from "./row-stream";
import { BEGIN, PreparesOn, ReadRows, ReadSeries, Run } from "./statements";

declare module "pg" {
  interface ClientBase {
    /** The protocol of a client written in JavaScript, a {@link Connection}. */
    readonly connection?: unknown;
    /** The client's settings, those of the URL included. */
    readonly connectionParameters: { readonly query_timeout?: unknown };
    /** The server's process for the session, which it names as the connection opens. */
    readonly processID: number | null;
  }
}

const CONNECTION_ERROR = "error";

const DISK_FULL = "53100";

const SHARED_MEMORY_SOURCE = "dsm_impl.c";

/** A plan the session cached, as a function's is, keeps the workers it was made with until discarded. */
const WITHOUT_WORKERS = sql`SET LOCAL max_parallel_workers_per_gather = 0; DISCARD PLANS`;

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

  /**
   * Reads a statement once `before` ran in order, all in one round trip. They go one by one over a
   * client that is not `pg`'s JavaScript one, and under a `query_timeout`, which bounds each alone.
   */
  public async readAfter(
    before: readonly Sql[],
    statement: Sql,
  ): Promise<Row[]> {
    const { connection, connectionParameters } = this.native;
    if (
      connection instanceof Connection &&
      !connectionParameters.query_timeout
    ) {
      return this.#answered(ReadSeries(this.native, [...before, statement]));
    }
    for (const each of before) {
      await this.apply(each);
    }
    return this.read(statement);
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

  public stream(statement: Sql, batchSize: number): Promise<RowStream> {
    return OpenRowStream(this, statement, batchSize);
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
  clients: Clients,
  statement: Sql,
  answer: (result: QueryResult<QueryResultRow>) => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const bound = Bind(statement, SPELLING);
    clients.next((refused, client) => {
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

/** {@link Driver.idle} over the clients of a pool. */
export function IdleClients(
  clients: Clients,
): () => StatementRunner | undefined {
  const runner: StatementRunner = {
    read: (statement) =>
      OnNextClient(clients, statement, ({ rows }) =>
        rows.map((row) => new ClientRow(row)),
      ).catch(async (err: unknown) => {
        if (!(err instanceof DatabaseError && IsSharedMemoryFull(err))) {
          throw err;
        }
        const connection = new PostgresConnection(await clients.take());
        try {
          return await connection.readWithoutWorkers(statement);
        } finally {
          connection.release();
        }
      }),
    write: (statement) =>
      OnNextClient(clients, statement, ({ rowCount }) => rowCount ?? 0),
  };
  return () => (clients.hasIdle ? runner : undefined);
}
