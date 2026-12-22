import type { Table, ValueProxy } from "@antelopejs/interface-database";

import type {
  StoredBook,
  StoredNote,
  StoredReview,
  StoredShelf,
} from "./dataset";

/** The tables one query reads: the books with or without the declared indexes, the reviews, the shelves and the notes. */
export interface QueryTables {
  readonly books: Table<StoredBook>;
  /** The same books read across every instance. */
  readonly everyBook: Table<StoredBook>;
  readonly reviews: Table<StoredReview>;
  readonly shelves: Table<StoredShelf>;
  readonly notes: Table<StoredNote>;
  /** The notes of the small instance. */
  readonly smallNotes: Table<StoredNote>;
  readonly indexed: boolean;
  readonly rows: number;
}

export type QueryKind =
  | "filter"
  | "orderBy"
  | "lookup"
  | "get"
  | "group"
  | "instance"
  | "write"
  | "feed";

/**
 * Runs a query and answers how to read what identifies its answer: ids, in order where the query
 * defines one. Reading it is left to the caller, outside the time it measures.
 */
export type Run = () => Promise<() => string[]>;

/** A query ready to run any number of times, and how to let go of what its runs share. */
export interface OpenQuery {
  readonly run: Run;
  readonly close: () => Promise<void>;
}

/** One query of the benchmark, before it is bound to a table with or without indexes. */
export interface QuerySpec {
  readonly kind: QueryKind;
  /** What the query asks, which the forms of one question share. */
  readonly question: string;
  readonly form: string;
  /** The call a consumer writes, on the table with or without indexes. */
  readonly call: (indexed: boolean) => string;
  /** The tables of books it is asked of: without the indexes, with them, or both. */
  readonly tables: readonly boolean[];
  /** Makes the query ready, outside the time any run measures: a feed is opened here. */
  readonly open: (tables: QueryTables) => Promise<OpenQuery>;
  readonly expected: (rows: number) => string[];
}

/** A query bound to one of the two book tables. */
export interface QueryCase extends QuerySpec {
  readonly id: string;
  readonly indexed: boolean;
}

export const PAGE = 20;
export const FILTERED_BOOK = 54321;

/** The one book the filters find, inside any row count. */
export function FilteredBook(rows: number): number {
  return FILTERED_BOOK % rows;
}

export function PlainTitle(row: ValueProxy<StoredBook>): ValueProxy<string> {
  return row.key("title").key("fr");
}

/** A row as an answer holds it; a book a lookup or join did not find is `null`. */
export interface Identified {
  readonly _id?: string;
}

export function IdOf(row: Identified | null | undefined): string {
  return row?._id ?? "<none>";
}

export function Ids(rows: readonly Identified[]): string[] {
  return rows.map(IdOf);
}

export type Open = QuerySpec["open"];

export const BOTH_TABLES = [false, true];
export const BARE_TABLE = [false];
export const INDEXED_TABLE = [true];

/** A query whose runs share nothing. */
export function Repeated(
  run: (tables: QueryTables) => Promise<() => string[]>,
): Open {
  return async (tables) => ({
    run: () => run(tables),
    close: async () => {},
  });
}
