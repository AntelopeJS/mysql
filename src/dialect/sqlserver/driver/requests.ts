import { type Connection, Request, TYPES } from "tedious";

import { ClientRow, type Row } from "../../../driver";
import {
  IsBigInt,
  IsBoolean,
  IsNumber,
} from "../../../implementations/database/guards";
import type { Bound, SqlValue } from "../../../statement";
import { LONGEST_TIMER_MS } from "../../timers";

/** The longest text SQL Server holds outside `max`, in UTF-16 units. */
const SIZED_TEXT = 4000;

/**
 * Adds an argument with a type that depends on its size only by one threshold. The server compiles a
 * plan per list of types, and the client would size a text by its own length.
 */
function AddArgument(request: Request, name: string, value: SqlValue): void {
  if (IsNumber(value)) {
    request.addParameter(name, TYPES.Float, value);
  } else if (IsBigInt(value)) {
    request.addParameter(name, TYPES.BigInt, value.toString());
  } else if (Buffer.isBuffer(value)) {
    request.addParameter(name, TYPES.VarBinary, value, { length: Infinity });
  } else {
    const length = (value ?? "").length > SIZED_TEXT ? Infinity : SIZED_TEXT;
    request.addParameter(name, TYPES.NVarChar, value, { length });
  }
}

/** What `tedious` reads a cell as. */
type Received = string | number | bigint | boolean | Date | Buffer | null;

/** A column of a row as `tedious` hands it over. */
interface ReceivedColumn {
  readonly metadata: { readonly colName: string };
  readonly value: Received;
}

/** A `bit` arrives as a boolean and an instant as a `Date`, and leave as the number and the text the decoding reads. */
function Cell(value: Received): Exclude<Received, boolean | Date> {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return IsBoolean(value) ? Number(value) : value;
}

function RowOf(columns: readonly ReceivedColumn[]): Row {
  return new ClientRow(
    Object.fromEntries(
      columns.map(({ metadata, value }) => [metadata.colName, Cell(value)]),
    ),
  );
}

/** The first error a request raised, which is the cause of the ones the server raises after it. */
function CauseOf(error: Error): Error {
  const errors: unknown[] = error instanceof AggregateError ? error.errors : [];
  const [first] = errors;
  return first instanceof Error ? first : error;
}

export interface Answer {
  readonly rows: Row[];
  /** The rows the last statement of the request changed: a trigger's own statements end before it. */
  readonly count: number;
}

/** How one request runs. */
export interface Running {
  /** Whether the server takes the text as a batch, whose settings the session keeps and which has no arguments. */
  readonly isBatch?: boolean;
  /** The time the statement may take; none where it is 0. */
  readonly timeoutMs: number;
}

function RequestOf(
  { sql: text, args }: Bound,
  timeoutMs: number,
  done: (error: Error | undefined) => void,
): Request {
  const request = new Request(text, (error) =>
    done(error ? CauseOf(error) : undefined),
  );
  request.setTimeout(Math.min(timeoutMs, LONGEST_TIMER_MS));
  args.forEach((value, index) => AddArgument(request, `p${index + 1}`, value));
  return request;
}

/** Runs one request on a connection that runs no other. */
export function Run(
  connection: Connection,
  bound: Bound,
  { isBatch, timeoutMs }: Running,
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const rows: Row[] = [];
    let count = 0;
    const counted = (changed: number | undefined) => {
      count = changed ?? count;
    };
    const request = RequestOf(bound, timeoutMs, (error) => {
      if (error) {
        reject(error);
      } else {
        resolve({ rows, count });
      }
    });
    request.on("row", (columns: ReceivedColumn[]) => rows.push(RowOf(columns)));
    request.on("doneInProc", counted);
    request.on("done", counted);
    if (isBatch) {
      connection.execSqlBatch(request);
    } else {
      connection.execSql(request);
    }
  });
}

/** The rows of an open request, taken off the wire no faster than they are read. */
export class RequestedRows {
  readonly #rows: Row[] = [];
  readonly #request: Request;
  readonly #ended: Promise<void>;
  readonly #opened: Promise<void>;
  #wanted: number;
  #isDone = false;
  #failure?: Error;
  #wake?: () => void;

  /** Asks for the rows, and reads up to `ahead` of them before anyone wants one. */
  public constructor(
    connection: Connection,
    bound: Bound,
    private readonly ahead: number,
  ) {
    this.#wanted = ahead;
    const ended = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<void>();
    this.#ended = ended.promise;
    this.#opened = opened.promise;
    this.#request = RequestOf(bound, 0, (error) => {
      this.#isDone = true;
      this.#failure = error;
      this.#wake?.();
      opened.resolve();
      ended.resolve();
    });
    this.#request.on("columnMetadata", () => opened.resolve());
    this.#request.on("row", (columns: ReceivedColumn[]) => {
      this.#rows.push(RowOf(columns));
      if (this.#rows.length >= this.#wanted) {
        this.#request.pause();
        this.#wake?.();
      }
    });
    connection.execSql(this.#request);
  }

  /** Waits until the server has taken the statement up, or refused it. */
  public async open(): Promise<void> {
    await this.#opened;
    if (this.#failure) {
      throw this.#failure;
    }
  }

  public async next(count: number): Promise<Row[]> {
    while (this.#rows.length < count && !this.#isDone) {
      const { promise, resolve } = Promise.withResolvers<void>();
      this.#wake = resolve;
      this.#wanted = Math.max(count, this.ahead);
      this.#request.resume();
      await promise;
    }
    if (this.#failure && this.#rows.length < count) {
      throw this.#failure;
    }
    return this.#rows.splice(0, count);
  }

  /** Stops the statement where it still runs, and answers once the connection takes another one. */
  public async end(): Promise<void> {
    if (!this.#isDone) {
      this.#request.cancel();
      this.#request.resume();
    }
    await this.#ended;
  }
}
