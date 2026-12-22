import type { Sql } from "../statement";

/** What a select that {@link InPlaceSyntax.collect} aggregates in place answers of its rows. */
export interface CollectedRows {
  readonly distinct: boolean;
  readonly order?: Sql;
  readonly offset?: number;
  readonly count?: number;
}

/**
 * How an engine that reads no outer column inside a derived table answers a nested query without
 * one: its rows are aggregated in the select that reads the outer row, and read back as rows only
 * through a walk, which reads the outer row where a derived table cannot.
 */
export interface InPlaceSyntax {
  /**
   * Aggregates JSON elements into an array, empty rather than SQL NULL over no row, with the rows
   * the select it is in would answer: deduplicated, in the order of its sort terms, and bounded by
   * its offset and count.
   */
  collect(element: Sql, rows: CollectedRows): Sql;
  /** Whether {@link InPlaceSyntax.collect} answers rows its order ties in the reverse of the order it read them in. */
  readonly reversesTies: boolean;
  /**
   * The text a dedup compares a JSON value by, which two values share exactly when a `DISTINCT`
   * keeps one of them; SQL NULL stays SQL NULL.
   */
  dedupText(json: Sql): Sql;
  /**
   * A number the engine can key a lookup by, which two equal texts share, SQL NULL included. Two
   * different texts may share it too.
   */
  hash(text: Sql): Sql;
  /**
   * One row holding the {@link InPlaceSyntax.hash} of a text, as a FROM item without its alias,
   * and the column that holds the hash at that alias. The engine builds a key on a derived table
   * for an equality with a column of a table joined before it, and not with an outer column.
   */
  hashRow(text: Sql, alias: string): HashRow;
  /** A select the engine materializes once, rather than merging it into the query that reads it. */
  materialized(select: Sql): Sql;
  /** One element of the array {@link InPlaceSyntax.held} holds: a row's hash and its key parts. */
  hashedKey(hash: Sql, key: readonly Sql[]): Sql;
  /**
   * A one-row table holding an array of {@link InPlaceSyntax.hashedKey} elements of `parts` key
   * parts, and how a select inside the row it is read for reads the elements back as rows.
   */
  held(array: Sql, parts: number, alias: string): HeldKeys;
  /**
   * An aggregate over the rows of a select, true where the array of their
   * {@link InPlaceSyntax.hashedKey} elements, of the key parts `key` reads in each row, fits in
   * the largest aggregate the engine builds. Past it the engine cuts an aggregate short or answers
   * SQL NULL, with a warning only.
   */
  heldFits(key: readonly Sql[]): Sql;
  /**
   * A one-row table holding the `parts` texts of a JSON array the row it is read for computes, as
   * a FROM item without its alias, and each text's column at `alias`, in the binary collation a
   * table's columns compare in. Every column is SQL NULL where the array is.
   */
  heldTexts(array: Sql, parts: number, alias: string): HeldTexts;
  /**
   * The elements of a JSON array, each an array of `parts` texts, as the rows of a FROM item
   * without its alias, and each text's column at `alias`, as {@link InPlaceSyntax.heldTexts}
   * reads them. No row where the array is SQL NULL.
   */
  heldElements(array: Sql, parts: number, alias: string): HeldTexts;
}

/** What {@link InPlaceSyntax.heldTexts} answers. */
export interface HeldTexts {
  readonly from: Sql;
  readonly columns: readonly Sql[];
}

/** What {@link InPlaceSyntax.hashRow} answers. */
export interface HashRow {
  readonly from: Sql;
  readonly hash: Sql;
}

/** What {@link InPlaceSyntax.held} answers. */
export interface HeldKeys {
  /** The one-row table, as a FROM item without its alias. */
  readonly from: Sql;
  /**
   * The held elements as rows: the FROM item without its alias, and each row's hash and key parts
   * at `alias`.
   */
  rows(alias: string): {
    readonly from: Sql;
    readonly hash: Sql;
    readonly key: readonly Sql[];
  };
}
