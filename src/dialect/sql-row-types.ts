import type { Ordering } from "../implementations/database/json";
import type { SqlType } from "../implementations/database/types";
import { type Sql, ident, sql } from "../statement";
import type { ScalarKind } from "./sql-types";

/**
 * A correlated subselect brought into the statement that reads it: the join clause that brings it
 * in, absent where the engine reads it inline instead, and how the row reads its one column.
 */
interface CorrelatedRead {
  readonly join?: Sql;
  readonly value: Sql;
}

/** A key looked up in a table for each row of a statement. */
export interface KeyLookup {
  /** A select of the table's rows, each its `id` and, as `value`, the scalar it is looked up by. */
  readonly rows: Sql;
  /** What the statement's row looks up. */
  readonly sought: Sql;
  readonly kind: ScalarKind;
}

/** What {@link RowSyntax.keyedJoin} answers. */
export interface KeyedJoinSyntax {
  /**
   * The select kept from being merged into the statement that reads it as a derived table, so each
   * column it computes is computed once per row.
   */
  unmerged(select: Sql): Sql;
  /**
   * A number two values equal as JSON share, SQL NULL where the value is, which a derived table is
   * keyed by where the JSON text it holds cannot be. Two unequal values may share it too.
   */
  jsonHash(value: Sql): Sql;
  /** A column of a derived table read so the engine builds no index to look it up by. */
  unindexed(column: Sql): Sql;
}

/** The rows a select answers, of those its other clauses find. */
export interface RowBounds {
  readonly count?: number;
  readonly offset?: number;
  /** Whether the select sorts its rows. */
  readonly ordered: boolean;
  /** Whether the select dedups its rows. */
  readonly distinct: boolean;
}

/** Where a select bounds its rows: ahead of its select list, and after its `ORDER BY`. */
export interface BoundClauses {
  readonly head?: Sql;
  readonly tail?: Sql;
}

/** How a select locks the rows it reads against every other writer: a hint after the table's alias, or its last clause. */
interface LockSyntax {
  readonly hint?: Sql;
  readonly clause?: Sql;
}

/** How a scalar is tested against the rows of a subselect of one column. */
interface AmongSyntax {
  /** Whether a value equals one of the rows, in the form an index over the value serves. */
  test(value: Sql, rows: Sql): Sql;
  /**
   * The elements of a JSON array as the rows of a subselect of texts, a string as its own text.
   * Absent where the engine reads them no faster than a walk of the array.
   */
  texts?(array: Sql): Sql;
  /** Whether a test no index serves costs far more than reading the value, so it is asked only where one does. */
  readonly needsIndex: boolean;
  /**
   * Whether the index of an external relation's column finds an element only once it is converted to
   * the column's type. SQLite converts it by the column's affinity as it compares.
   */
  readonly converts: boolean;
  /**
   * Whether the rows a list key finds end in `_id` order. An index finds them in the order of the
   * key's elements, and MySQL and MariaDB promise the order they had without it. PostgreSQL
   * promises none, and takes up to a quarter longer to sort them.
   */
  readonly ordersById: boolean;
  /**
   * A table, without its alias, whose rows are read in the order of `keys`, an ordered subselect
   * held at `alias` that a condition of the statement ties to them. MySQL reads the documents of
   * many rows faster this way than it sorts them. Absent where the engine sorts the rows themselves.
   */
  readonly inKeyOrder?: (keys: Sql, alias: string, table: Sql) => Sql;
}

/** The clause that keeps a derived table from being merged into the statement that reads it. */
interface FenceSyntax {
  readonly clause: Sql;
  /** Whether a fenced table is read row by row, rather than stored whole before its first row is. */
  readonly streams: boolean;
  /** Whether a value that runs a query is worth storing every row for, however few reads it has. */
  readonly holdsSubselects?: true;
}

/**
 * How the engine cuts a page from the rows an index sorts, where ending the sort with the row key
 * costs it that index.
 *
 * - `apart`: a unique index serves no sort that ends with the row key. `through` spells what follows a
 *   table's alias to read it through an index which holds the row key last, though the optimizer does
 *   not count on it. The server refuses the statement where the index is missing. `choosesKeys` is set
 *   where the engine's sort carries every column the statement selects, so that a page is chosen by
 *   its row keys and its rows are read once chosen. `plannedAlone` ends a statement the server is to
 *   plan for its own values, where it would else run it by the plan it made for the first ones.
 * - `value`: the index does not hold the row key.
 */
export type SortedPageSyntax =
  | {
      readonly kind: "apart";
      readonly through?: (index: string) => Sql;
      readonly choosesKeys?: true;
      readonly plannedAlone?: Sql;
    }
  | { readonly kind: "value" };

/** What a document made of a row holds for one of its columns, beside the column's own value. */
export interface DocumentMade {
  /**
   * The JSON value the overflow column still holds under the column's name, SQL NULL where it holds
   * none. Absent for a document made of the column alone.
   */
  readonly left?: Sql;
  /**
   * What a merge read as it made the document: the whole row's document, or one made of fields a stage
   * before it named. Absent where no merge did.
   */
  readonly merged?: "row" | "fields";
}

/** How rows are chosen by their own columns ahead of a lookup or a projection. */
interface AheadOfLookupSyntax {
  /** A declared scalar column of a row, as the document made of the row answers it. */
  documented(column: Sql, kind: ScalarKind, made: DocumentMade): Sql;
  /** Set where the JSON the engine stores holds each key of an object once, whoever wrote it. */
  readonly keysOnce?: true;
  /**
   * Set where the engine makes the document of every row before it sorts them for a page, unless the
   * page is a derived table. PostgreSQL sorts no side of a nested loop, and computes a cheap document
   * ahead of the sort. MySQL joins every row's lookup ahead of a sort no index serves.
   */
  readonly pagesApart?: true;
}

/** Row-level constructs that differ between engines in algorithm, not only in spelling. */
export interface RowSyntax {
  /** Equality that holds between two SQL NULLs. */
  nullSafeEqual(left: Sql, right: Sql): Sql;
  /**
   * A value, never SQL NULL, that two values {@link RowSyntax.nullSafeEqual} finds equal share, and
   * two others may share too. A join tests it for equality ahead of that. Present where the engine
   * compares every pair of rows of a join on {@link RowSyntax.nullSafeEqual} alone.
   */
  readonly nullSafeKey?: (value: Sql, type: SqlType) => Sql;
  /** Two rows compared part by part, on an engine that takes no `(a, b) = (c, d)`. */
  readonly compared?: (
    left: readonly Sql[],
    right: readonly Sql[],
    operator: Ordering,
  ) => Sql;
  /** A condition that reads a value and always holds, which costs the engine the least per row. */
  alwaysReading(value: Sql): Sql;
  /** The rows of two selects of the same columns, every one of both, as a derived table without its alias. */
  concatenated(left: Sql, right: Sql): Sql;
  /**
   * Set where {@link RowSyntax.concatenated} selects a computed value for nothing once no clause reads
   * it, but still reads the columns of a row, so that a bare count costs less over the value.
   */
  readonly dropsUnreadValue?: true;
  /**
   * Set where `AVG` also sums the squares of its numbers, so it fails on two different ones past
   * 1e154. A sum divided by a count does not, and costs no more over a column, which it reads twice.
   */
  readonly meanSumsSquares?: true;
  /**
   * The clauses bounding a result to `count` rows after skipping `offset`, either of them absent;
   * none when both are, but where a sorted select needs one. The counts are bound, so one statement
   * serves every page.
   */
  limit(bounds: RowBounds): BoundClauses;
  /** Set where an `ORDER BY` takes no term twice; the second settles nothing on any engine. */
  readonly sortsOnce?: true;
  /** What a window sorts by where the rows have no order, on an engine whose `ROW_NUMBER` needs one. */
  readonly anyOrder?: Sql;
  readonly lock: LockSyntax;
  /**
   * Whether `columns` equal one of `rows`, each a value per column, on an engine that takes no
   * `(a, b) IN ((…), (…))` or few arguments; absent where that is how it is spelled. It answers
   * nothing where one equality after the other is the only way. `isNative` says that the columns
   * compare as their database compares them.
   */
  readonly oneOf?: (
    columns: readonly Sql[],
    rows: readonly (readonly Sql[])[],
    isNative: boolean,
  ) => Sql | undefined;
  /**
   * Brings in a subselect that answers at most one row, correlated to the row it is read for, at
   * `alias`; `column` is the one column it selects. A row it answers nothing for reads SQL NULL.
   */
  lookup(subselect: Sql, alias: string, column: string): CorrelatedRead;
  /**
   * How the stages after a lookup or a projection choose rows ahead of it. Absent where the engine
   * reads the looked-up table once for every row, and present where it reads it once for each.
   */
  readonly aheadOfLookup?: AheadOfLookupSyntax;
  /**
   * The least id of the rows a key stands in, SQL NULL where it stands in none, as a join at `alias`
   * that reads the table once for every row of the statement. Absent where a subselect of
   * {@link RowSyntax.lookup} finds the row for no more.
   */
  readonly firstOfKey?: (
    lookup: KeyLookup,
    alias: string,
  ) => Required<CorrelatedRead>;
  readonly among: AmongSyntax;
  /** Absent where the optimizer reads an index that ends with the row key in the order of both. */
  readonly sortedPage?: SortedPageSyntax;
  /**
   * Set where a `merge` costs far more per row than the sort of a page, so that a page sorted by a
   * member the merge lays over each row is cut first and only its own rows are merged. `"values"` is
   * for a member no nested query computes, since the sort would run that query once per time it spells
   * the member. `"queries"` is for any member, and a mapper that reads one back reads its value rather
   * than the merged row. MariaDB parses the text of the whole row several times for each of its keys.
   */
  readonly mergesPageLast?: "values" | "queries";
  /** An `_id` as a derived table hands it to a sort, in the collation that sort compares it by. */
  tieKey(id: Sql): Sql;
  /**
   * Restricts a table joined as itself to the rows whose `column`, the one every index of the table
   * leads with, holds `value`, as part of the join's condition. `lookup` says whether an index can
   * look each row of the join up by a column the condition names after `column`; where none can,
   * the restriction leaves the server free to read the rows once and hash join them.
   */
  joinScope(column: Sql, value: Sql, lookup: boolean): Sql;
  /**
   * Whether the engine joins on a condition no index serves by nested loop, evaluating it once per
   * pair of rows. Where it hash joins, it computes each equality's operands once per row instead.
   */
  readonly nestedLoopJoin: boolean;
  /**
   * How a join computes an operand of its equality once per row, in a derived table. Present where
   * {@link RowSyntax.nestedLoopJoin} holds; absent where the engine hash joins, which evaluates an
   * operand once per row already.
   */
  readonly keyedJoin?: KeyedJoinSyntax;
  /**
   * How an inner join is spelled where an index looks each row of the joined table up, on an engine
   * that would else read that table first; absent where the engine is left to order the two.
   */
  readonly lookupJoin?: "CROSS JOIN";
  /**
   * A one-row table, without its alias, holding a JSON value the row it is read for computes, and
   * how that row reads the value back once the table is at `alias`. It stands where a derived table
   * selecting the value would, which MariaDB cannot correlate.
   */
  hold(value: Sql, alias: string): { readonly from: Sql; readonly value: Sql };
  /**
   * {@link RowSyntax.hold} of a value at the depth it has, nested no deeper by the table. It may
   * have no row where the value is SQL NULL.
   */
  holdBare(
    value: Sql,
    alias: string,
  ): { readonly from: Sql; readonly value: Sql };
  /**
   * How a stored row reads a declared field whose column is NULL: as a key it lacks, or as `null`,
   * or else the value of that name its overflow document still holds, which the column could not.
   */
  readonly nullFields: "null" | "absent";
  /** How a derived table is kept unmerged; absent where the engine is left to choose. */
  readonly fence?: FenceSyntax;
  /**
   * A value a derived table selects, so written that a row computes it once however often the
   * statement reads the column. Present where no clause or bound of the table does that.
   */
  readonly computedOnce?: (value: Sql, type: SqlType) => Sql;
  /**
   * Whether a grouped select reads a group term through `MIN`, an aggregate of the group. MySQL
   * reads a bare term inside a subquery of a grouped select off another group's row, once the
   * select is read again for each row of an enclosing query.
   */
  readonly aggregatesGroupTerms: boolean;
  /**
   * Whether the values of a dedup are counted by `COUNT(DISTINCT …)` in the select that reads the
   * rows. PostgreSQL sorts every value for that count, where it hashes a derived table's.
   */
  readonly countsDistinct: boolean;
  /**
   * Brings a value in as a column at `alias`, for an aggregate or a `GROUP BY` to read. Present
   * where neither takes a value that holds a subselect, nor one that reads an outer row beside its own.
   */
  readonly lift?: (value: Sql, alias: string) => Required<CorrelatedRead>;
  /** A group's own term through an aggregate of the group, which answers it with the type it has. */
  termOfGroup(term: Sql): Sql;
  /**
   * An aggregate of a group's rows as the group's mapper reads it, wherever in the mapper that is.
   * Absent where an aggregate may stand inside the aggregate of a subquery as it is.
   */
  readonly mapperAggregate?: (aggregate: Sql) => Sql;
  /**
   * Whether a condition holds on any row of a group. Absent where an aggregate may not read an outer
   * row's column beside its own, on an engine where a `WHERE` that reads both is safe instead.
   */
  readonly anyRow?: (condition: Sql) => Sql;
  /** An aggregate that skips SQL NULL, applied by `call` to an operand of the rows that meet a condition. */
  aggregateOf(call: (operand: Sql) => Sql, operand: Sql, kept: Sql): Sql;
}

const HELD = "value";

/** Holds a value in a one-row derived table, for engines whose `SELECT` subqueries correlate. */
export function Hold(value: Sql, alias: string) {
  return {
    from: sql`(SELECT ${value} AS ${ident(HELD)})`,
    value: sql`${ident(alias)}.${ident(HELD)}`,
  };
}
