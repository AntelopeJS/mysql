import assert from "node:assert";
import type { QueryStage } from "@antelopejs/interface-database/common";

import { type Sql, join, sql } from "../../statement";
import type { Compiled } from "./sql";
import type { DecodingContext, SubqueryProvider } from "./context";
import { type Relation, SetProjection } from "./relation";
import { NestedBeside, Render } from "./render";
import { ReadBack } from "./wrap";
import {
  Folded,
  RefuseSecondTerminal,
  RowsOf,
  SplitAtDedup,
  TermOf,
} from "./group-fold";

/**
 * A read of a group's rows or key that MySQL or MariaDB cannot answer in one statement, refused
 * while the statement is built.
 */
class NestedGroupRead extends Error {
  public readonly code = "ANTELOPEJS_MYSQL_NESTED_GROUP_READ";
}

/**
 * Refuses, on an engine that collects nested rows in place, a read of a group's stream that MariaDB
 * answers wrong: from the mapper of another group nested in it, which then answers one inner
 * group's key for every inner group; from the callback of a `map` over an array, or from a query
 * over ordered or bounded rows, where the stream's aggregate is read inside another aggregate. A
 * slice's bounds and a filter's callback sit in the walk's `WHERE`, outside its aggregate, and
 * MariaDB answers them.
 */
function RefuseStreamRead(key: Compiled, context: DecodingContext): void {
  if (context.dialect.sql.json.inPlace === undefined) {
    return;
  }
  const place = context.streamReadPlace(key);
  const where = place.innerGroup
    ? "a group nested in the group's mapper"
    : place.elementMap
      ? "the callback of a map over an array"
      : place.window
        ? "a query over ordered or sliced rows nested in the group's mapper"
        : undefined;
  if (where !== undefined) {
    throw new NestedGroupRead(
      `A group's stream is read in ${where}, which MariaDB answers with another group's rows. Read the stream in the group's own select, or run a query per group`,
    );
  }
}

/** What the stages make of `rows`, in a subselect of its own. `term` is a column of the rows. */
function FoldedApart(
  rows: Relation,
  term: Sql,
  stages: readonly QueryStage[],
  context: DecodingContext,
): Compiled {
  const [ahead, mapped] = SplitAtDedup(stages);
  const joins: Sql[] = [];
  const value = Folded(rows, term, ahead, joins, context);
  rows.joins.push(...joins);
  const read: Compiled = {
    sql: sql`(${Render(SetProjection(rows, value))})`,
    type: value.type,
  };
  return FoldedValues(read, mapped, context);
}

/** What the stages from a `map` on make of the distinct values collected in `list`, or the list itself. */
function FoldedValues(
  list: Compiled,
  stages: readonly QueryStage[],
  context: DecodingContext,
): Compiled {
  const [first] = stages;
  if (!first) {
    return list;
  }
  if (list.type.kind !== "array") {
    RefuseSecondTerminal(first);
  }
  const values = ReadBack(list.sql, list.type.elem, context);
  return FoldedApart(values.relation, values.rowNumber, stages, context);
}

/**
 * The rows of the group the select is at, read again where a query nested in the mapper reads them:
 * a derived copy of the grouped rows with each group term beside each row, grouped again by those
 * terms, and kept where every term matches the group's own.
 *
 * The match is an aggregate in the `HAVING`, but on SQL Server, which refuses it there and takes a
 * `WHERE`. The other engines answer wrong with a `WHERE`: where a subselect reads the group's column
 * outside an aggregate, they run the aggregate around that subselect in the group's select rather
 * than in the query nested in the mapper, which then answers more than one row, or the wrong one.
 *
 * The group's own term is read through an aggregate of the group's select: MySQL 9.7 reads a bare
 * term that is not a column, over a group that aggregates in a temporary table, as the term of one
 * group for every group, and PostgreSQL refuses it. Every engine refuses that aggregate where the
 * group's select is itself inside the aggregate of an enclosing query, so a group two queries deep
 * fails rather than answer another group's rows. `held` are the group's own terms where a select
 * around the group's reads them as columns, which none of this concerns.
 */
function GroupRowsAgain(
  grouped: Relation,
  held: readonly Sql[] | undefined,
  context: DecodingContext,
): Relation {
  const terms = grouped.groupBy.map((term) => term.sql);
  const { relation: rows, columns } = NestedBeside(
    RowsOf(grouped),
    terms,
    "_group",
    context,
  );
  rows.groupBy = columns.map((column, index) => ({
    sql: column,
    type: grouped.groupBy[index].type,
  }));
  const syntax = context.dialect.sql.rows;
  const matching = (own: (term: Sql) => Sql) =>
    columns.map((column, index) =>
      syntax.nullSafeEqual(column, held?.[index] ?? own(terms[index])),
    );
  if (syntax.anyRow) {
    rows.having = [
      syntax.anyRow(
        join(
          matching((term) => syntax.termOfGroup(term)),
          sql` AND `,
        ),
      ),
    ];
  } else {
    rows.where = matching((term) => term);
  }
  return rows;
}

/**
 * A sub-stream whose value reads the row of a query nested in the mapper, which the group's select
 * cannot aggregate: a subselect inside that query, over the group's rows read again.
 */
function SubStreamAgain(
  grouped: Relation,
  held: readonly Sql[] | undefined,
  stages: readonly QueryStage[],
  context: DecodingContext,
): Compiled {
  const rows = GroupRowsAgain(grouped, held, context);
  return FoldedApart(rows, TermOf(rows), stages, context);
}

/** What a group's mapper read of the group's rows, in the order it read them. */
export interface StreamReads {
  readonly folds: Compiled[];
  /** Whether a `map` read the distinct values of one of the folds. */
  mapsValues: boolean;
}

/**
 * The subquery provider a `group` binds its stream parameter to, over the rows of one group.
 *
 * One mapper calls this provider as many times as it names the parameter, and no call changes the
 * relation. The joins a collected dedup needs are pushed to `joins`, and left for the group's select
 * to carry. A sub-stream read inside a query nested in the mapper reads the group's rows again inside
 * that query instead, rather than an aggregate of the group's select from inside another aggregate.
 *
 * A fold whose distinct values a `map` reads is noted in `reads` with every other, for the mapper to
 * be built again over a select of them all by {@link HeldStreamProvider}: MariaDB answers the
 * `DISTINCT` of a long text wrong where a subselect of the group's select reads it in its `FROM`.
 */
export function SubStreamProvider(
  relation: Relation,
  key: Compiled,
  joins: Sql[],
  reads: StreamReads,
  context: DecodingContext,
): SubqueryProvider {
  const depth = context.depth;
  return (stages) => {
    RefuseStreamRead(key, context);
    return context.foldingGroupRows(key, () => {
      if (context.depth > depth) {
        return SubStreamAgain(relation, undefined, stages, context);
      }
      const [ahead, mapped] = SplitAtDedup(stages);
      const fold = Folded(relation, TermOf(relation), ahead, joins, context);
      const { mapperAggregate } = context.dialect.sql.rows;
      const read = mapperAggregate
        ? { ...fold, sql: mapperAggregate(fold.sql) }
        : fold;
      reads.folds.push(read);
      reads.mapsValues ||= mapped.length > 0;
      return FoldedValues(read, mapped, context);
    });
  };
}

/** A group's terms and folds as a select of them all answers them, read by the select around it. */
export interface HeldGroup {
  readonly grouped: Relation;
  readonly terms: readonly Sql[];
  readonly folds: readonly Compiled[];
}

/**
 * The provider of a group's mapper built again over a select of the folds the first build read, in
 * the same order.
 */
export function HeldStreamProvider(
  { grouped, terms, folds }: HeldGroup,
  context: DecodingContext,
): SubqueryProvider {
  const depth = context.depth;
  const unread = [...folds];
  return (stages) => {
    if (context.depth > depth) {
      return SubStreamAgain(grouped, terms, stages, context);
    }
    const fold = unread.shift();
    assert(fold, "A group's mapper reads as many folds as it did before");
    return FoldedValues(fold, SplitAtDedup(stages)[1], context);
  };
}
