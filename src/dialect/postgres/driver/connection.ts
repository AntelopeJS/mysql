import type { ClientBase, PoolClient, QueryResultRow } from "pg";

import { Logger } from "../../../logger";
import {
  type HeldConnection,
  type Isolation,
  ParseRow,
  type Row,
  type RowStream,
} from "../../../driver";
import { Bind, type Sql, sql } from "../../../statement";
import { ERRORS } from "../errors";
import { SPELLING } from "../spelling";
import { OpenRowStream } from "./row-stream";

declare module "pg" {
  interface ClientBase {
    /** The server's process for the session, which it names as the connection opens. */
    readonly processID: number | null;
  }
}

const CONNECTION_ERROR = "error";

const BEGIN: Record<Isolation, Sql> = {
  "read-committed": sql`BEGIN ISOLATION LEVEL READ COMMITTED`,
  session: sql`BEGIN`,
};

function ReportHeldFailure(err: Error): void {
  Logger.Warn(
    "the connection under a borrowed PostgreSQL client failed while it was checked out",
    err,
  );
}

function Run(client: ClientBase, statement: Sql) {
  const bound = Bind(statement, SPELLING);
  return client.query<QueryResultRow>(bound.sql, [...bound.args]);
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
  public constructor(private readonly native: PoolClient) {
    native.on(CONNECTION_ERROR, ReportHeldFailure);
  }

  public get id(): number {
    return this.native.processID ?? 0;
  }

  public async read(statement: Sql): Promise<Row[]> {
    const { rows } = await Run(this.native, statement);
    return rows.map((row) => ParseRow(Object.entries(row)));
  }

  public async write(statement: Sql): Promise<number> {
    const { rowCount } = await Run(this.native, statement);
    return rowCount ?? 0;
  }

  public apply(statement: Sql): Promise<number> {
    return this.write(statement);
  }

  /** `EXPLAIN` checks the account's privileges on what the statement names, which `PREPARE` does not. */
  public async prepares(statement: Sql): Promise<boolean> {
    try {
      await Run(this.native, sql`EXPLAIN ${statement}`);
      return true;
    } catch (error) {
      if (
        error instanceof Error &&
        ERRORS.classify(error).kind !== "connection" &&
        !ERRORS.unanswered(error)
      ) {
        return false;
      }
      throw error;
    }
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
    this.native.release();
  }

  public destroy(): void {
    this.native.off(CONNECTION_ERROR, ReportHeldFailure);
    this.native.release(true);
  }
}
