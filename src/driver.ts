import type { Dialect } from "./dialect";
import type { Sql } from "./statement";

/** A value a result column arrives as: JSON, dates and big numbers as text. */
type Cell = string | number | null | Buffer;

/** One result row, keyed by column alias. */
export interface Row {
  get(column: string): Cell | undefined;
  /** The columns with their cells, in the order the statement selects them. */
  entries(): Iterable<readonly [string, Cell]>;
}

/** What a cursor reads from, and the one thing it must give back: the connection it holds. */
export interface RowStream {
  /**
   * Up to `count` rows, in order, waiting as long as the result is short of them. Fewer than
   * `count` rows means the result is exhausted.
   */
  next(count: number): Promise<Row[]>;
  /** Gives the connection up. Total: a stream already closed answers at once. */
  close(): Promise<void>;
}

/** The isolation a transaction asks for: READ COMMITTED, or whatever the session has. */
export type Isolation = "read-committed" | "session";

/** A pooled connection its caller owns until it releases or destroys it, one statement at a time. */
export interface HeldConnection {
  /** The server's id of the session, which a statement that stops another session's names. */
  readonly id: number;
  /**
   * Runs a statement and answers its rows. A read the engine could not answer whole fails, whether
   * the engine failed the statement or only warned.
   */
  read(statement: Sql): Promise<Row[]>;
  /** Runs a data change and answers the rows it matched, a row it left as it was included. */
  write(statement: Sql): Promise<number>;
  /** Runs a statement the engine does not prepare, as DDL is; answers the rows it matched. */
  apply(statement: Sql): Promise<number>;
  /**
   * Whether the server would take a statement from the account, which it checks without running it.
   * A refusal answers false; a lost connection, or a server that could not take the statement up at
   * all, fails.
   */
  prepares(statement: Sql): Promise<boolean>;
  /**
   * Drops what the session keeps of a statement it ran, for a long one that seldom runs again.
   * Absent where the session may keep it.
   */
  readonly forget?: (statement: Sql) => void;
  begin(isolation: Isolation): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  /**
   * Opens a statement whose rows are read a batch at a time, free of the statement timeout. The
   * stream owns the connection from here on: closing it releases or destroys the connection, and
   * so does an open that fails.
   */
  stream(statement: Sql, batchSize: number): Promise<RowStream>;
  /**
   * Stops the statement the connection is running, which then fails as an interrupted one. Absent
   * where only a statement of another session can stop it, or nothing can.
   */
  readonly interrupt?: () => void;
  /**
   * Bounds how long each statement runs until the connection is given back, and 0 bounds none.
   * Absent where a setting of the session does.
   */
  readonly limit?: (timeoutMs: number) => void;
  /** Gives the connection back to the pool. */
  release(): void;
  /** Closes the connection, which ends its session and whatever the session still holds. */
  destroy(): void;
}

/** Told of one table, as `TableLabel` names it, or of none when any table may have changed. */
export type Heard = (table?: string) => void;

/** Runs one statement at a time, as a {@link HeldConnection} does. */
export type StatementRunner = Pick<HeldConnection, "read" | "write">;

/** A pool of connections to one server, through the engine's own client library. */
export interface Driver {
  readonly dialect: Dialect;
  /** What to change when no connection becomes available, in the names of the client's own options. */
  readonly poolAdvice: string;
  acquire(): Promise<HeldConnection>;
  /**
   * Runs statements on a connection that is idle now, which costs less than taking the connection out
   * of the pool. Answers nothing where none is idle: the caller then takes one, and waits for it.
   * Absent where a statement needs its connection for more than one round trip.
   */
  readonly idle?: () => StatementRunner | undefined;
  /**
   * Tells `heard` of every announcement on `channel`, over a connection of its own, until the
   * function it answers is called. It answers once the server listens, or once a first attempt
   * failed: a connection that fails is opened again, and `heard` is then told that any table may
   * have changed, since what was announced meanwhile is gone. Absent where the engine announces
   * nothing.
   */
  readonly listen?: (
    channel: string,
    heard: Heard,
  ) => Promise<() => Promise<void>>;
  end(): Promise<void>;
}

function IsCell(value: unknown): value is Cell {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    Buffer.isBuffer(value)
  );
}

/** A row as the client library built it, keyed by column. A cell is checked as it is read. */
export class ClientRow<
  T extends Readonly<Record<string, unknown>>,
> implements Row {
  public constructor(private readonly cells: T) {}

  /** Refuses a value the module's driver options never produce. */
  public get(column: string): Cell | undefined {
    if (!Object.hasOwn(this.cells, column)) {
      return undefined;
    }
    const held = this.cells[column];
    const cell =
      held instanceof Uint8Array && !Buffer.isBuffer(held)
        ? Buffer.from(held.buffer, held.byteOffset, held.byteLength)
        : held;
    if (!IsCell(cell)) {
      const kind = Object.prototype.toString.call(cell);
      throw new Error(
        `Column '${column}' arrived as ${kind}, which the module's driver options never produce`,
      );
    }
    return cell;
  }

  public entries(): Iterable<readonly [string, Cell]> {
    return Object.keys(this.cells).map(
      (column) => [column, this.get(column) ?? null] as const,
    );
  }
}
