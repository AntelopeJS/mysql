import type { Sql } from "../statement";

/** What matches a row of the written table to a row of the read, each side as the statement names it. */
export interface RowMatch {
  readonly written: Sql;
  readonly selected: Sql;
  /** Set for a text column whose value many rows share, though the server's statistics may say one does. */
  readonly shared?: true;
}

/** What selects the rows of a write, as conditions on the written row itself. */
interface WrittenSelection {
  readonly conditions: readonly Sql[];
  /** Whether every row that meets the conditions is selected, so that they can stand for the read. */
  readonly isWhole: boolean;
}

/** The rows a write changes: those of `table`, at `alias`, that match a row `read` selects, at `readAlias`. */
export interface TargetedRows {
  /** The written table, already at `alias`. */
  readonly table: Sql;
  readonly alias: string;
  readonly read: Sql;
  readonly readAlias: string;
  readonly on: readonly RowMatch[];
  /** Set where the write must lock the rows in the order of their key before it changes one. */
  readonly locksFirst?: true;
  /** Set where the engine {@link WriteSyntax.checksWritten} and no stage of the read nests its table. */
  readonly selection?: WrittenSelection;
}

/** What an update does to the rows it targets. */
export interface RowChange {
  readonly set: Sql;
  /** What a targeted row must also satisfy to be changed. */
  readonly where: readonly Sql[];
  /** Whether `set` resets a column to a `DEFAULT` the server computes, such as the current time. */
  readonly computedDefault?: boolean;
  /** Whether the read selects one row at most. */
  readonly isSingle?: boolean;
}

/** A document a write computes from each row it changes, and names free to hold it at. */
interface ComputedDocument {
  readonly value: Sql;
  readonly alias: string;
  readonly column: string;
}

/** The `SET` list that takes a computed document apart, and the rows to update, which may hold the document. */
interface ComputedChange {
  readonly rows: TargetedRows;
  readonly set: Sql;
}

/** One `INSERT`, by its parts. */
export interface InsertParts {
  readonly table: Sql;
  /** What `taken` names the table's columns behind, where it reads one. */
  readonly alias?: string;
  readonly columns: readonly string[];
  /** A value per column for each row; no column stands for one row of defaults. */
  readonly rows: readonly (readonly Sql[])[];
  /** What changes the row already holding `key`, in place of inserting, where the insert settles a taken key. */
  readonly taken?: { readonly key: readonly string[]; readonly set: Sql };
  /** A value of each written row the statement answers, under the name `as`. */
  readonly answers?: {
    readonly value: (column: (name: string) => Sql) => Sql;
    readonly as: string;
  };
}

/** A table a write names by its key, not through a read. */
export interface KeyedRows {
  /** The table, already at `alias`. */
  readonly table: Sql;
  readonly alias: string;
  readonly where: Sql;
}

/** An update of several rows of a table, each to values of its own, in an order the caller states. */
export interface OrderedUpdate {
  /** The most that one statement takes, `bytes` being those of its text and its values together. */
  readonly most: { readonly rows: number; readonly bytes: number };
  /** Changes the rows one after the other, by ascending `order`. */
  update(rows: KeyedRows, set: Sql, order: Sql): Sql;
}

/** An insert that settles a taken key by itself, in the one statement. */
export interface ConflictSyntax {
  /** The value the row that was not inserted gives a column. */
  readonly incoming: (column: string) => Sql;
  /** A stored document with every member of an incoming one set. */
  readonly merged: (stored: Sql, incoming: Sql) => Sql;
  /** Several inserts as one statement, or as they are on an engine whose `WITH` holds no insert. */
  together(statements: readonly Sql[]): readonly Sql[];
  /** Several inserts that each answer one `column`, as statements that answer them in the order given. */
  answered(inserts: readonly Sql[], column: string): readonly Sql[];
  /**
   * Set where the row an insert proposes is checked before the row that holds its key is found: it
   * needs every required column, and may name a key another insert of the statement names.
   */
  readonly checksProposed?: true;
}

/**
 * How writes of several rows that overlap take turns, on an engine that locks a row as the statement
 * changes it, in the order its plan reaches the rows, and is slow to find two of them waiting for
 * each other.
 */
interface TurnSyntax {
  /** The write as one that fails as a lock wait soon after another writer holds it up. */
  first(rows: TargetedRows, write: (rows: TargetedRows) => Sql): Sql;
  /** The write as one that does not meet the others that run again in a deadlock. */
  again(rows: TargetedRows, write: (rows: TargetedRows) => Sql): Sql;
}

/** How an engine changes the rows a read of the same table selects. */
export interface WriteSyntax {
  /**
   * Whether the read must lock each row exclusively as it reaches it. An engine where it need not
   * computes a write from the row as it stands once its lock is held, so a lone statement loses no
   * concurrent change.
   */
  readonly locksRead: boolean;
  /**
   * Whether the read names its table by the alias of the written one, so that the write can put the
   * conditions of the read on the row it writes. An engine that does not run the read again for a row
   * it waited for tests only those again.
   */
  readonly checksWritten: boolean;
  /**
   * How an update, a replace or a delete runs: `true` in a transaction of its own, where the module can
   * fail one for a warning after the server ran it; `false` alone, at the session's isolation level;
   * or alone behind this statement, which sets the level of the next transaction.
   */
  readonly transacts: boolean | Sql;
  /** Which side holds a row as it was before the statement, for the values a write computes from it. */
  readonly before: "written" | "read";
  /** One column of the written table, at `alias`, given a value. */
  assignment(alias: string, column: string, value: Sql): Sql;
  /** Columns given the values read out of one document, which is computed once per row. */
  assignments(
    rows: TargetedRows,
    columns: readonly string[],
    document: ComputedDocument,
    values: (document: Sql) => readonly Sql[],
  ): ComputedChange;
  update(rows: TargetedRows, change: RowChange): Sql;
  remove(rows: TargetedRows): Sql;
  /**
   * {@link remove} for a table the module owns. Set where the plan of `remove` can read rows of the
   * table it does not delete.
   */
  readonly removeOwned?: (rows: TargetedRows) => Sql;
  insert(parts: InsertParts): Sql;
  /** Whether an insert can answer values of the rows it wrote. */
  readonly answersInserts: boolean;
  /** Changes, or deletes, the rows of a table its own columns name. */
  updateRows(rows: KeyedRows, set: Sql): Sql;
  removeRows(rows: KeyedRows): Sql;
  /** Absent where {@link WriteSyntax.conflict} settles taken keys, the one use of such an update. */
  readonly ordered?: OrderedUpdate;
  /** Absent where the server ends a deadlock at once, so a rerun costs little. */
  readonly turns?: TurnSyntax;
  /** Absent where an insert that finds a key taken acts on any unique key, whichever row it collided with. */
  readonly conflict?: ConflictSyntax;
}
