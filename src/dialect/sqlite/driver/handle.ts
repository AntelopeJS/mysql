import {
  DatabaseSync,
  type SQLOutputValue,
  type StatementSync,
} from "node:sqlite";

import type { Bound } from "../../../statement";
import { ClientRow, type Row } from "../../../driver";
import {
  IsBigInt,
  IsNumber,
  IsString,
} from "../../../implementations/database/guards";
import { FUNCTIONS, type FunctionValue } from "../functions";
import { RestartMatching } from "../match";
import type { Location } from "../options";
import { SPELLING } from "../spelling";

/** The statements a connection keeps prepared, the one used longest ago dropped first. */
const MAX_PREPARED = 512;

/**
 * What every connection sets before its first use. `busy_timeout` is 0 since SQLite's own wait would
 * hold the event loop.
 */
const PRAGMAS = `
PRAGMA busy_timeout = 0;
PRAGMA foreign_keys = ON;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -65536;
PRAGMA mmap_size = 268435456;
`;

/**
 * What a file the module owns is kept in. In WAL a reader never waits for a writer, and a commit
 * appends to the log without a sync of its own: a loss of power may undo the last commits, and never
 * damages the file. The mode stays with the file, so one the module does not own keeps its own.
 */
const OWNED_PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
`;

const MEMORY = ":memory:";

/** The schema SQLite gives the database a connection opens, whatever its file is called. */
const OPENED_SCHEMA = "main";
/** The other name SQLite keeps for itself, for the temporary tables of a connection. */
const TEMPORARY_SCHEMA = "temp";

type Argument = Exclude<FunctionValue, null>;

/** An integer as a number, or as its digits where a number would round it. */
function Readable(value: SQLOutputValue): SQLOutputValue {
  if (!IsBigInt(value)) {
    return value;
  }
  const rounded = Number(value);
  return Number.isSafeInteger(rounded) ? rounded : String(value);
}

/** A blob, which no function of the module reads, counts as nothing. */
function IsArgument(value: SQLOutputValue): value is Argument {
  return IsString(value) || IsNumber(value);
}

function Register(database: DatabaseSync): void {
  for (const { name, arity, run } of FUNCTIONS) {
    const call = (...values: SQLOutputValue[]) => {
      const given = values.map(Readable).filter(IsArgument);
      return given.length < arity ? null : run(...given);
    };
    Object.defineProperty(call, "length", { value: arity });
    const options = { deterministic: true, useBigIntArguments: true };
    database.function(name, options, call);
  }
}

type Cells = Record<string, SQLOutputValue>;

/**
 * The rows of a statement, one read at a time. The first is read at once, since that is when SQLite
 * takes the lock it may be refused. A read that fails resets the statement, which else keeps what it
 * asked for.
 */
class SteppedRows implements Iterator<Row> {
  #first?: IteratorResult<Cells>;

  public constructor(private readonly steps: Iterator<Cells>) {
    this.#first = this.#step();
  }

  public next(): IteratorResult<Row> {
    const step = this.#first ?? this.#step();
    this.#first = undefined;
    return step.done
      ? { done: true, value: undefined }
      : { value: new ClientRow(step.value) };
  }

  public return(): IteratorResult<Row> {
    this.steps.return?.();
    return { done: true, value: undefined };
  }

  #step(): IteratorResult<Cells> {
    try {
      return this.steps.next();
    } catch (error) {
      this.return();
      throw error;
    }
  }
}

/** Refuses to attach a file under a name SQLite keeps for itself, which it compares without case. */
function AssertAttachable(schema: string): void {
  if ([OPENED_SCHEMA, TEMPORARY_SCHEMA].includes(schema.toLowerCase())) {
    throw new Error(
      `SQLite keeps the name '${schema}' for itself, and external mode names the schema after the file: rename the file, or name a link to it in the url`,
    );
  }
}

/** One connection to the database, and the statements it keeps prepared. */
export class Handle {
  readonly #database: DatabaseSync;
  readonly #isInMemory: boolean;
  readonly #schema?: string;
  readonly #prepared = new Map<string, StatementSync>();

  /**
   * Opens a database the module owns, or attaches one it does not under the name its schema id
   * gives, beside an empty database of the connection's own. One whose schema id is the name SQLite
   * gives the database it opens is opened instead.
   */
  public constructor(location: Location, schema?: string) {
    const file = location.kind === "memory" ? MEMORY : location.file;
    this.#isInMemory = location.kind === "memory";
    this.#schema = schema;
    const isAttached = schema !== undefined && schema !== OPENED_SCHEMA;
    if (isAttached) {
      AssertAttachable(schema);
    }
    this.#database = new DatabaseSync(isAttached ? MEMORY : file);
    try {
      this.#database.exec(PRAGMAS);
      if (schema === undefined) {
        this.#database.exec(OWNED_PRAGMAS);
      } else if (isAttached) {
        this.#database
          .prepare(`ATTACH DATABASE ? AS ${SPELLING.identifier(schema)}`)
          .run(file);
      }
      Register(this.#database);
    } catch (error) {
      this.#database.close();
      throw error;
    }
  }

  /** Whether the connection was not closed. */
  public get isOpen(): boolean {
    return this.#database.isOpen;
  }

  /** Whether a transaction is open. SQLite ends one by itself after some failures, such as a full disk. */
  public get isInTransaction(): boolean {
    return this.#database.isTransaction;
  }

  public rows({ sql, args }: Bound): Row[] {
    RestartMatching();
    return this.#statement(sql)
      .all(...args)
      .map((row) => new ClientRow(row));
  }

  /** Runs a statement and answers the rows it changed. */
  public run({ sql, args }: Bound): number {
    RestartMatching();
    return Number(this.#statement(sql).run(...args).changes);
  }

  /** The rows of a statement one at a time, through a statement no other call can reset. */
  public iterate({ sql, args }: Bound): Iterator<Row> {
    RestartMatching();
    return new SteppedRows(this.#database.prepare(sql).iterate(...args));
  }

  /** Whether SQLite can prepare a statement, which it checks the names and the shape of. */
  public prepares({ sql }: Bound): boolean {
    try {
      this.#database.prepare(sql);
      return true;
    } catch {
      return false;
    }
  }

  /** A number that changes once another connection, of any process, committed to the file. */
  public dataVersion(): number {
    const schema = SPELLING.identifier(this.#schema ?? OPENED_SCHEMA);
    const [version] = Object.values(
      this.#statement(`PRAGMA ${schema}.data_version`).get() ?? {},
    );
    return Number(version);
  }

  /** Closes the connection. The one to a database in memory stays, since the database ends with it. */
  public close(): void {
    if (!this.#isInMemory) {
      this.#prepared.clear();
      this.#database.close();
    }
  }

  #statement(text: string): StatementSync {
    const known = this.#prepared.get(text);
    if (known) {
      this.#prepared.delete(text);
      this.#prepared.set(text, known);
      return known;
    }
    const prepared = this.#database.prepare(text);
    this.#prepared.set(text, prepared);
    if (this.#prepared.size > MAX_PREPARED) {
      const [oldest] = this.#prepared.keys();
      this.#prepared.delete(oldest);
    }
    return prepared;
  }
}
