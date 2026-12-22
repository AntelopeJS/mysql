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
  begin(isolation: Isolation): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  /**
   * Opens a statement whose rows are read a batch at a time, free of the statement timeout. The
   * stream owns the connection from here on: closing it releases or destroys the connection, and
   * so does an open that fails.
   */
  stream(statement: Sql, batchSize: number): Promise<RowStream>;
  /** Gives the connection back to the pool. */
  release(): void;
  /** Closes the connection, which ends its session and whatever the session still holds. */
  destroy(): void;
}

/** Told of one table, as `TableLabel` names it, or of none when any table may have changed. */
export type Heard = (table?: string) => void;

/** A pool of connections to one server, through the engine's own client library. */
export interface Driver {
  readonly dialect: Dialect;
  /** What to change when no connection becomes available, in the names of the client's own options. */
  readonly poolAdvice: string;
  acquire(): Promise<HeldConnection>;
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

/** The failure of a cell the module's driver options never produce, of the kind `Object.prototype.toString` names. */
function UnexpectedCell(column: string, kind: string): Error {
  return new Error(
    `Column '${column}' arrived as ${kind}, which the module's driver options never produce`,
  );
}

/** Reads the cells of one driver row into a {@link Row}. */
export function ParseRow(cells: Iterable<readonly [string, unknown]>): Row {
  const parsed = new Map<string, Cell>();
  for (const [column, value] of cells) {
    if (!IsCell(value)) {
      throw UnexpectedCell(column, Object.prototype.toString.call(value));
    }
    parsed.set(column, value);
  }
  return parsed;
}

/** A row whose cells arrive in order, beside the position of each column, which the rows of a result share. */
export class PositionedRow implements Row {
  public constructor(
    private readonly positions: ReadonlyMap<string, number>,
    private readonly cells: readonly unknown[],
  ) {}

  public get(column: string): Cell | undefined {
    const position = this.positions.get(column);
    return position === undefined ? undefined : this.cell(column, position);
  }

  public entries(): Iterable<readonly [string, Cell]> {
    return Array.from(
      this.positions,
      ([column, position]) => [column, this.cell(column, position)] as const,
    );
  }

  private cell(column: string, position: number): Cell {
    const cell = this.cells[position];
    if (!IsCell(cell)) {
      throw UnexpectedCell(column, Object.prototype.toString.call(cell));
    }
    return cell;
  }
}
