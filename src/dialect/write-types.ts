import type { Sql } from "../statement";

/** What matches a row of the written table to a row of the read, each side as the statement names it. */
export interface RowMatch {
  readonly written: Sql;
  readonly selected: Sql;
}

/** The rows a write changes: those of `table`, at `alias`, that match a row `read` selects, at `readAlias`. */
export interface TargetedRows {
  /** The written table, already at `alias`. */
  readonly table: Sql;
  readonly alias: string;
  readonly read: Sql;
  readonly readAlias: string;
  readonly on: readonly RowMatch[];
}

/** What an update does to the rows it targets. */
export interface RowChange {
  readonly set: Sql;
  /** What a targeted row must also satisfy to be changed. */
  readonly where: readonly Sql[];
  /** Whether `set` resets a column to a `DEFAULT` the server computes, such as the current time. */
  readonly computedDefault?: boolean;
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

/** An insert that settles a taken key by itself, in the one statement. */
export interface ConflictSyntax {
  /** The clause that applies `set` to the row already holding `key`, in place of inserting. */
  readonly clause: (key: readonly string[], set: Sql) => Sql;
  /** The value the row that was not inserted gives a column. */
  readonly incoming: (column: string) => Sql;
  /** A stored document with every member of an incoming one set. */
  readonly merged: (stored: Sql, incoming: Sql) => Sql;
  /** Several inserts as one statement, or as they are on an engine whose `WITH` holds no insert. */
  together(statements: readonly Sql[]): readonly Sql[];
  /** Several inserts that each answer one `column`, as statements that answer them in the order given. */
  answered(inserts: readonly Sql[], column: string): readonly Sql[];
}

/**
 * How writes of several rows that overlap take turns, on an engine that locks a row as the statement
 * changes it, in the order its plan reaches the rows, and is slow to find two of them waiting for
 * each other.
 */
interface TurnSyntax {
  /** The rows, for a statement that fails as a lock wait soon after another writer holds it up. */
  readonly first: (rows: TargetedRows) => TargetedRows;
  /** The rows, for a statement that locks them all in the order of their key, then changes them. */
  readonly again: (rows: TargetedRows) => TargetedRows;
}

/** How an engine changes the rows a read of the same table selects. */
export interface WriteSyntax {
  /**
   * Whether the read must lock each row exclusively as it reaches it, in a transaction. An engine
   * where it need not computes a write from the row as it stands once its lock is held, so a lone
   * statement loses no concurrent change. It does not run the read again: a row that left the
   * selection while the statement waited for it is still written.
   */
  readonly locksRead: boolean;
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
  /** What an insert that names no column gives in place of its columns and their values. */
  readonly defaults: Sql;
  /** Absent where the server ends a deadlock at once, so a rerun costs little. */
  readonly turns?: TurnSyntax;
  /** Absent where an insert that finds a key taken acts on any unique key, whichever row it collided with. */
  readonly conflict?: ConflictSyntax;
}
