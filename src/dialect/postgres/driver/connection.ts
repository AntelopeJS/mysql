import type { PoolClient } from "pg";

import { Logger } from "../../../logger";
import {
  type HeldConnection,
  type Isolation,
  type Row,
  type RowStream,
} from "../../../driver";
import { type Sql, sql } from "../../../statement";
import { OpenRowStream } from "./row-stream";
import { PreparesOn, ReadRows, Run } from "./statements";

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

  public read(statement: Sql): Promise<Row[]> {
    return ReadRows(this.native, statement);
  }

  public async write(statement: Sql): Promise<number> {
    const { rowCount } = await Run(this.native, statement);
    return rowCount ?? 0;
  }

  public apply(statement: Sql): Promise<number> {
    return this.write(statement);
  }

  public prepares(statement: Sql): Promise<boolean> {
    return PreparesOn(this.native, statement);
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
