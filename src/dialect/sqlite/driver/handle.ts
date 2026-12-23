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

/** One connection to the database, and the statements it keeps prepared. */
export class Handle {
  readonly #database: DatabaseSync;
  readonly #isInMemory: boolean;
  readonly #schema?: string;
  readonly #prepared = new Map<string, StatementSync>();

  /**
   * Opens a database the module owns, or attaches one it does not under the name its schema id
   * gives, beside an empty database of the connection's own.
   */
  public constructor(location: Location, schema?: string) {
    const file = location.kind === "memory" ? MEMORY : location.file;
    this.#isInMemory = location.kind === "memory";
    this.#schema = schema;
    this.#database = new DatabaseSync(schema === undefined ? file : MEMORY);
    try {
      this.#prepare(file);
    } catch (error) {
      this.#database.close();
      throw error;
    }
  }

  /** Whether a transaction is open. SQLite ends one by itself after some failures, such as a full disk. */
  public get isInTransaction(): boolean {
    return this.#database.isTransaction;
  }

  public rows({ sql, args }: Bound): Row[] {
    return this.#statement(sql)
      .all(...args)
      .map((row) => new ClientRow(row));
  }

  /** Runs a statement and answers the rows it changed. */
  public run({ sql, args }: Bound): number {
    return Number(this.#statement(sql).run(...args).changes);
  }

  /** The rows of a statement one at a time, through a statement no other call can reset. */
  public iterate({ sql, args }: Bound): Iterator<Row> {
    const rows = this.#database.prepare(sql).iterate(...args);
    return Iterator.from(rows).map((row) => new ClientRow(row));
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
    const schema = SPELLING.identifier(this.#schema ?? "main");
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

  #prepare(file: string): void {
    this.#database.exec(PRAGMAS);
    if (this.#schema === undefined) {
      this.#database.exec(OWNED_PRAGMAS);
    } else {
      this.#database
        .prepare(`ATTACH DATABASE ? AS ${SPELLING.identifier(this.#schema)}`)
        .run(file);
    }
    Register(this.#database);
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
