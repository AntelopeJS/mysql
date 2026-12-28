import type { Sql } from "../statement";
import type { Row } from "../connection";
import type { KeyColumn } from "../implementations/database/paths";
import type {
  ColumnPlan,
  DeclaredColumn,
  IndexPlan,
  TablePlan,
} from "../implementations/database/plan";
import type { TableName } from "./names";
import type { MovedValues } from "./overflow-moves";

/** A column as the catalog reports it. `type` is the engine's full column type, lowercased. */
export interface ObservedColumn {
  readonly name: string;
  readonly type: string;
  readonly generated: boolean;
  readonly comment: string;
  /**
   * Whether it is more than a type and a comment, such as a default, on an engine that has to state
   * the whole column to change its comment.
   */
  readonly constrained?: boolean;
}

/** A secondary index as the catalog reports it. A part over an expression has no column name. */
export interface ObservedIndex {
  readonly name: string;
  readonly unique: boolean;
  readonly comment: string;
  readonly columns: readonly (string | undefined)[];
  /** Whether it serves reads; a build that failed may leave one that does not. */
  readonly valid: boolean;
}

/** A column that takes another type, as the catalog holds it, and what the module derived from it. */
export interface RetypedColumn {
  /** The type it has, as {@link ObservedColumn} spells it; the declared one where only the comment changes. */
  readonly type: string;
  /** The key columns that read it, and the indexes over it or over one of them, which are there now. */
  readonly keyColumns: readonly string[];
  readonly indexes: readonly string[];
}

/** What sits at a table name: `table` for a base table, `other` for a view or anything else. */
export interface ObservedTable {
  readonly kind: "table" | "other";
  readonly comment: string;
  readonly columns: readonly ObservedColumn[];
  readonly indexes: readonly ObservedIndex[];
  /** The names of the table's triggers, whoever made them. */
  readonly triggers: readonly string[];
}

/** A row's primary key, in key order. */
export interface RowKey {
  readonly instance: string;
  readonly id: string;
}

/**
 * What a failed convergence statement means.
 *
 * - `lockTimeout`: it waited too long for a lock and changed nothing; try again later.
 * - `present`: what it creates already exists. `absent`: what it drops is already gone.
 * - `interrupted`: the statement was killed.
 * - `refused`: the server rejected this statement and the session is still usable.
 * - `disconnected`: the connection ended, as a server restart, a network drop or a `KILL` ends it.
 * - `broken`: anything else.
 */
export type DdlFailure =
  | "lockTimeout"
  | "present"
  | "absent"
  | "interrupted"
  | "refused"
  | "disconnected"
  | "broken";

/** The registry table instance ids are recorded in, by its column names. */
export interface InstancesTable extends TableName {
  readonly schema: string;
  readonly instance: string;
  readonly created: string;
}

/**
 * How an engine moves a new column's values out of `_extra` a key range at a time, where the
 * statement that adds the column commits before any value moves.
 */
export interface BackfillSyntax {
  /**
   * Marks the session's updates as moving stored values without changing any document, so a watched
   * table's triggers log none of them, until `end` runs or the session ends.
   */
  readonly begin: Sql;
  readonly end: Sql;
  /** The key of the `rows`-th row after `after`, in key order: where one chunk ends. */
  bound(table: TableName, after: RowKey | undefined, rows: number): Sql;
  /**
   * Moves a declared field's values into its column, for the rows after `after` up to `through`. A
   * value the column cannot hold stays in `_extra`, and a row already moved no longer matches, so the
   * statement can run again over the same rows.
   */
  chunk(
    table: TableName,
    column: DeclaredColumn,
    moved: MovedValues,
    after: RowKey | undefined,
    through: RowKey | undefined,
  ): Sql;
}

/**
 * How the tables of a schema converge on an engine that rolls DDL back with its transaction: all in
 * one, which no index build of the same table may meet. The DDL would wait for the build while it
 * holds a snapshot the build waits for, so each side takes the table's lock first.
 */
export interface TransactionalDdl {
  /** Waits for a named lock, which the transaction then holds until it ends. */
  readonly lock: (name: string) => Sql;
  /** Takes the lock of every table for the transaction without waiting; one row, `acquired` 1 or 0. */
  readonly claim: (tables: readonly TableName[]) => Sql;
  /** Waits for a table's lock, which the session holds while it builds the table's indexes. */
  hold(table: TableName): Sql;
  release(table: TableName): Sql;
  /** Moves a declared field's values out of `_extra` and into its column, which logs no change where the engine can. */
  moveValues(
    table: TableName,
    column: DeclaredColumn,
    moved: MovedValues,
  ): readonly Sql[];
}

/**
 * The statements convergence runs. The server applies each one atomically or not at all, and a list
 * runs in order, each statement on its own: one that stops part way leaves a catalog the next plan
 * goes on from.
 */
export interface DdlSyntax {
  /** Absent where each DDL statement commits on its own; tables then converge a statement at a time. */
  readonly transactional?: TransactionalDdl;
  /** Creates the namespace a schema's tables live in when absent, where the engine gives each one. */
  readonly createNamespace?: (name: string) => Sql;
  /** Whether the module created the table for the schema and table `comment` names, as far as the catalog tells. */
  owns(comment: string, observed: ObservedTable): boolean;
  /**
   * Marks a table with `comment` that has none, on an engine where an earlier release created tables
   * without one. It fails where another session marked the table meanwhile.
   */
  readonly adopt?: (table: TableName, comment: string) => readonly Sql[];
  /** The table with every column of the plan, marked with `comment` where the engine tells it by one. */
  createTable(plan: TablePlan, comment: string): readonly Sql[];
  /**
   * Adds a column, a declared one nullable. An engine with a {@link BackfillSyntax} comments it
   * `comment`, which says its values still have to move; any other moves them here.
   */
  addColumn(
    table: TableName,
    column: ColumnPlan,
    comment: string,
  ): readonly Sql[];
  /**
   * Restates a declared column with its declared type and `comment`, and converts its values. The next
   * steps add again what an engine has to drop of `from` first.
   */
  readonly modifyColumn: (
    table: TableName,
    column: DeclaredColumn,
    comment: string,
    from: RetypedColumn,
  ) => readonly Sql[];
  /** Gives a declared column `comment` and changes nothing else of it; an empty one takes it away. */
  markColumn(
    table: TableName,
    column: DeclaredColumn,
    comment: string,
  ): readonly Sql[];
  /**
   * Whether some row holds in `_extra`, under a value of the column, one the column cannot hold: one
   * row, `hidden` 1 or 0.
   */
  hidesValue(table: TableName, column: DeclaredColumn): Sql;
  /** Adds a generated key column, signed with its definition, where the engine keys an index on one. */
  readonly addKeyColumn?: (table: TableName, key: KeyColumn) => Sql;
  /** Drops `indexes` and then `columns`, in one statement where the engine has one for both. */
  dropColumns(
    table: TableName,
    columns: readonly string[],
    indexes: readonly string[],
  ): readonly Sql[];
  /**
   * Drops indexes the plan no longer wants before a column they key on changes type, where the
   * server would otherwise build them again over the new one, and may refuse to.
   */
  readonly dropBeforeRetype?: (
    table: TableName,
    indexes: readonly string[],
  ) => Sql;
  /** Builds an index and signs it, without blocking writes where the engine can. */
  addIndex(table: TableName, index: IndexPlan): readonly Sql[];
  /** Replaces an index by the plan's under the same name, which serves reads until then where the engine can. */
  swapIndex(
    table: TableName,
    index: IndexPlan,
    replaced: ObservedIndex,
  ): readonly Sql[];
  dropIndex(table: TableName, name: string): Sql;
  /** Gives a replacement built under another name the index's own. */
  readonly renameIndex?: (table: TableName, from: string, to: string) => Sql;
  readonly backfill?: BackfillSyntax;
  /**
   * Bounds how long a statement of this session waits for a lock on a table, and lifts any limit on
   * how long it runs; `undefined` restores both.
   */
  lockWait(seconds: number | undefined): Sql;
  /**
   * Stops the statement another session is running; absent where the session itself is asked to stop,
   * by `HeldConnection.interrupt`, or runs each to its end.
   */
  readonly killQuery?: (connectionId: number) => Sql;
  /** The table instance ids are recorded in, created when absent. */
  readonly createInstances: (registry: InstancesTable) => Sql;
  /** Creates what holds the comments of tables and columns when absent, on an engine whose catalog holds none. */
  readonly createMarks?: Sql;
  /** Records an instance of a schema, and changes nothing where it is recorded already. */
  recordInstance(
    registry: InstancesTable,
    schema: string,
    instance: string,
  ): Sql;
  failure(error: Error): DdlFailure;
}

/**
 * The queries that observe owned tables, and the parser that reads one table's rows back. Each query
 * reads every table it is given in one statement, and `place` is, on each row, the position in that
 * list of the table the row is about.
 */
export interface CatalogSyntax {
  /** The connected database's name, as one row with a `name` column, where named locks are server-wide. */
  readonly readDatabase?: () => Sql;
  readonly readTables: (tables: readonly TableName[]) => Sql;
  readonly readColumns: (tables: readonly TableName[]) => Sql;
  readonly readIndexes: (tables: readonly TableName[]) => Sql;
  /** The names of the tables' triggers, where a trigger depends on its table's columns. */
  readonly readTriggers?: (tables: readonly TableName[]) => Sql;
  /** `undefined` when nothing sits at the name. */
  parseTable(
    table: readonly Row[],
    columns: readonly Row[],
    indexes: readonly Row[],
    triggers: readonly Row[],
  ): ObservedTable | undefined;
}
