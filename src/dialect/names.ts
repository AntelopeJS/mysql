import { type Sql, ident, sql } from "../statement";

/** Where a table lives: its name, and the namespace that holds it where the engine gives each schema id one. */
export interface TableName {
  readonly namespace?: string;
  readonly table: string;
}

/** A table as a statement names it, within its namespace where the engine gives it one. */
export function TableReference({ namespace, table }: TableName): Sql {
  return namespace === undefined
    ? ident(table)
    : sql`${ident(namespace)}.${ident(table)}`;
}

/** A table as a message names it. */
export function TableLabel({ namespace, table }: TableName): string {
  return namespace === undefined ? table : `${namespace}.${table}`;
}

/** The most characters an `_id` and an instance id hold. */
export interface KeyLimits {
  readonly id: number;
  readonly instance: number;
}

/** How an engine names what the module creates, within its own limit on a name's length. */
export interface NamingSyntax {
  /**
   * An arbitrary name, fitted to the engine's limit. One that fits is returned verbatim, so the
   * physical layout stays readable; a longer one is cut and ends in a digest of the whole name,
   * which keeps the mapping deterministic and injective in practice.
   */
  fit(name: string): string;
  /** A name as the engine compares it: two names that fold alike are one name. */
  readonly fold: (name: string) => string;
  /**
   * Reads which two of `names` the database takes for one, as one row of a `first` and a `second`, on
   * an engine where the collation of the database decides it, which {@link fold} cannot tell.
   */
  readonly alike?: (names: readonly string[]) => Sql;
  /** What bounds the columns that store the keys of a row; absent where they hold any text. */
  readonly limits?: KeyLimits;
  /** Whether `=` and a unique key take texts for equal that differ only in the spaces they end with. */
  readonly ignoresEndSpaces?: boolean;
  /** The physical table of a schema's table. */
  table(prefix: string, schemaId: string, tableId: string): TableName;
  /** The table every schema's named instances are recorded in, shared by every prefix in the database. */
  readonly instances: TableName;
  /** The physical name of a declared index of a table. */
  index(table: TableName, tableId: string, indexId: string): string;
  /** The physical name of the unprefixed twin a `crossInstance` index also gets. */
  twin(table: TableName, tableId: string, indexId: string): string;
  /**
   * Where an index's replacement is built before it takes the index's name, on an engine that keeps
   * the index of a drifted definition serving meanwhile. Such an engine names its indexes among its
   * tables, so every one of these names is distinct within a schema.
   */
  readonly replacement?: (index: string) => string;
}
