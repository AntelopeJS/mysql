import type { EventEmitter } from "node:events";
import type { PoolConnection, ResultSetHeader } from "mysql2/promise";

import type { Mode } from "../../../config";
import { Logger } from "../../../logger";
import {
  type HeldConnection,
  type Isolation,
  type Row,
  type RowStream,
} from "../../../driver";
import { Bind, type Sql, sql } from "../../../statement";
import type { MysqlDialect } from "..";
import { OwnedReadMayWarn } from "../checked-rows";
import { SPELLING } from "../spelling";
import { SendWithoutMissingIndex } from "./missing-index";
import { OpenRowStream } from "./row-stream";
import { ReadGrowingSortBuffer } from "./sort-buffer";
import { PreparesOn, ReadRows } from "./statements";
import { CutBehind, WarnedFailure } from "./warnings";

const CONNECTION_ERROR = "error";

/** Connections {@link MysqlConnection.destroy} destroyed, whose later failures are their destroy's own. */
const discarded = new WeakSet<object>();

/**
 * Applies to the next transaction only, so the session's own level is untouched. READ COMMITTED
 * takes no gap locks, which at REPEATABLE READ make two writers of different missing keys wait on
 * each other.
 */
const READ_COMMITTED = sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`;

/**
 * Gives a pooled connection, for its whole life, an `error` listener of its own.
 *
 * `mysql2` attaches a `once("error")` listener that removes a connection from the pool, and emits
 * `error` on a pooled connection for every fatal failure, a dropped socket, a server restart or a
 * `KILL` among them, whether or not a statement was running. Once that listener has fired, a second
 * `error`, such as a write attempted on the closed socket, has no listener, and an `error` event with
 * no listener is an uncaught exception that ends the host process.
 *
 * Logging is the whole handling: the pool discards the broken connection itself, and a statement
 * that was running on it rejects through its own callback. The listener is attached once, when the
 * pool creates the connection, and stays for the connection's life, so it never accumulates.
 */
export function GuardConnection<T extends EventEmitter>(
  connection: T,
  engine: () => string,
): T {
  connection.on(CONNECTION_ERROR, (err: Error) => {
    if (!discarded.has(connection)) {
      Logger.Warn(`a pooled ${engine()} connection failed`, err);
    }
  });
  return connection;
}

/** A connection of the pool that has run the session pin, under the pool's read timeout. */
export class MysqlConnection implements HeldConnection {
  public constructor(
    public readonly native: PoolConnection,
    private readonly dialect: MysqlDialect,
    private readonly statementTimeoutMs: number | undefined,
    private readonly mode: Mode,
  ) {}

  public get id(): number {
    return this.native.threadId;
  }

  /**
   * Where the engine answered SQL NULL with a warning for a JSON document nested deeper than it
   * builds, the read fails with that warning as its error, as MySQL fails the statement. MariaDB
   * keeps a warning listed until a statement that reads a table, so a read that fails too deep
   * clears the list before it fails, and the next read on this connection does not inherit the
   * warning. Asking for the list is a round trip, so an owned read asks only where
   * {@link OwnedReadMayWarn} holds. An external read always asks: a client's view or virtual column
   * can call a function the statement does not show. A read whose sort runs out of sort memory runs
   * again under a larger buffer, as {@link ReadGrowingSortBuffer} tells.
   */
  public read(statement: Sql): Promise<Row[]> {
    return ReadGrowingSortBuffer(this.native, () =>
      this.readFailingTooDeep(statement),
    );
  }

  /**
   * The pool connects with `FOUND_ROWS`, so a row a write matched and left unchanged counts. Where
   * the engine answered with a warning for a JSON document nested deeper than it builds, or for an
   * aggregate it cut short, the write fails as {@link read} does and clears the warning. The rows it
   * changed stay changed unless a transaction rolls them back.
   */
  public async write(statement: Sql): Promise<number> {
    let result: ResultSetHeader;
    try {
      [result] = await SendWithoutMissingIndex(
        this.uncapped(statement),
        (bound) =>
          this.native.execute<ResultSetHeader>(bound.sql, [...bound.args]),
      );
    } catch (err) {
      throw err instanceof Error
        ? await CutBehind(this.native, this.dialect, err)
        : err;
    }
    const warned =
      result.warningStatus > 0
        ? await WarnedFailure(this.native, this.dialect)
        : undefined;
    if (warned) {
      throw warned;
    }
    return result.affectedRows;
  }

  public async apply(statement: Sql): Promise<number> {
    const bound = Bind(this.uncapped(statement), SPELLING);
    const [result] = await this.native.query<ResultSetHeader>(bound.sql, [
      ...bound.args,
    ]);
    return result.affectedRows;
  }

  public prepares(statement: Sql): Promise<boolean> {
    return PreparesOn(this.native, this.dialect, statement);
  }

  public forget(statement: Sql): void {
    this.native.unprepare(Bind(this.uncapped(statement), SPELLING).sql);
  }

  public async begin(isolation: Isolation): Promise<void> {
    if (isolation === "read-committed") {
      await this.native.query(Bind(READ_COMMITTED, SPELLING).sql);
    }
    await this.native.beginTransaction();
  }

  public commit(): Promise<void> {
    return this.native.commit();
  }

  public rollback(): Promise<void> {
    return this.native.rollback();
  }

  /**
   * The server counts a streaming `SELECT` as executing until its last row is read, so the read
   * timeout would end a cursor whose reader is merely slow.
   */
  public async stream(statement: Sql, batchSize: number): Promise<RowStream> {
    try {
      await this.capReads(0);
    } catch (err) {
      this.native.destroy();
      throw err;
    }
    return OpenRowStream(this, this.dialect, statement, batchSize);
  }

  public release(): void {
    this.native.release();
  }

  /**
   * Gives back a connection {@link stream} lifted the read timeout of, with the timeout restored,
   * so the next statement on it is bounded as every pooled one is. A connection whose timeout cannot
   * be restored is destroyed rather than pooled unbounded.
   */
  public async releaseCapped(): Promise<void> {
    try {
      await this.capReads(this.statementTimeoutMs);
    } catch {
      this.native.destroy();
      return;
    }
    this.native.release();
  }

  /**
   * The driver closes the socket for writes only, so a statement it is still preparing goes on to
   * send its execute and the driver reports that write as a failed connection; such a failure is
   * the destroy's own, so it is not logged.
   */
  public destroy(): void {
    discarded.add(this.native.connection);
    this.native.destroy();
  }

  private async capReads(ms: number | undefined): Promise<void> {
    if (this.statementTimeoutMs && ms !== undefined) {
      const { session } = this.dialect;
      await this.native.query(Bind(session.statementTimeout(ms), SPELLING).sql);
    }
  }

  /** Without `statementTimeoutMs` no statement is bounded, and every statement goes as it was written. */
  private uncapped(statement: Sql): Sql {
    return this.statementTimeoutMs
      ? this.dialect.session.uncapped(statement)
      : statement;
  }

  private async readFailingTooDeep(statement: Sql): Promise<Row[]> {
    let rows: Row[];
    try {
      rows = await ReadRows(this.native, this.uncapped(statement));
    } catch (err) {
      throw err instanceof Error
        ? await CutBehind(this.native, this.dialect, err)
        : err;
    }
    const mayHaveWarned =
      this.dialect.capture.warnings !== undefined &&
      (this.mode === "external" || OwnedReadMayWarn(statement));
    const warned = mayHaveWarned
      ? await WarnedFailure(this.native, this.dialect)
      : undefined;
    if (warned) {
      throw warned;
    }
    return rows;
  }
}
