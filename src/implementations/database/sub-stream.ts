import assert from "node:assert";
import type { QueryStage } from "@antelopejs/interface-database/common";

import { type Sql, join, sql } from "../../statement";
import type { Compiled } from "./sql";
import type { DecodingContext, SubqueryProvider } from "./context";
import { CurrentValue, type Relation, SetProjection } from "./relation";
import { FromItem, JoinOn, NestedBeside, Render } from "./render";
import { ReadBack } from "./wrap";
import {
  Folded,
  RefuseSecondTerminal,
  RowsOf,
  SplitAtDedup,
  TermOf,
  TermsOf,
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

/** A fold of a group's rows, and the joins its select is to carry. */
interface FoldedRows {
  readonly rows: Relation;
  readonly joins: Sql[];
}

/** The fold of one group's rows that is compiling now, which a read of the stream inside it sits in. */
class OpenFold {
  #current?: FoldedRows;

  public get current(): FoldedRows | undefined {
    return this.#current;
  }

  public during<T>(fold: FoldedRows, build: () => T): T {
    const around = this.#current;
    this.#current = fold;
    try {
      return build();
    } finally {
      this.#current = around;
    }
  }
}

/**
 * What the stages make of `rows`, in a subselect of its own. `term` is a column of the rows, and
 * `open` is given where the rows are a group's.
 */
function FoldedApart(
  rows: Relation,
  term: Sql,
  stages: readonly QueryStage[],
  context: DecodingContext,
  open?: OpenFold,
): Compiled {
  const [ahead, mapped] = SplitAtDedup(stages);
  const joins: Sql[] = [];
  const fold = () => Folded(rows, term, ahead, joins, context);
  const value = open ? open.during({ rows, joins }, fold) : fold();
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
 * A relation's rows read again at an alias of their own, grouped by the terms they were grouped by,
 * each selected beside its row.
 */
function GroupedAgain(grouped: Relation, context: DecodingContext): Relation {
  const { relation, columns } = NestedBeside(
    RowsOf(grouped),
    TermsOf(grouped),
    "_group",
    context,
  );
  relation.groupBy = columns.map((column, index) => ({
    sql: column,
    type: grouped.groupBy[index].type,
  }));
  return relation;
}

/** Whether each of `columns` equals the one of `terms` at its place, two SQL NULLs included. */
function SameTerms(
  columns: readonly Sql[],
  terms: readonly Sql[],
  { dialect }: DecodingContext,
): Sql {
  return join(
    columns.map((column, index) =>
      dialect.sql.rows.nullSafeEqual(column, terms[index]),
    ),
    sql` AND `,
  );
}

/**
 * A sub-stream read inside a fold of the same group's rows, such as the least value each row is
 * measured from: no engine takes an aggregate inside an aggregate, so the fold reads it as a column.
 * It is folded once per group in a derived table joined to the rows by the group's terms. One that
 * reads the row being folded has another answer for each row, and is a subselect of that row.
 */
function SubStreamInFold(
  { rows: folded, joins }: FoldedRows,
  stages: readonly QueryStage[],
  open: OpenFold,
  context: DecodingContext,
): Compiled {
  const terms = TermsOf(folded);
  const [ahead, mapped] = SplitAtDedup(stages);
  const rows = GroupedAgain(folded, context);
  const own: Sql[] = [];
  const { value, readsRow } = context.nesting(() => ({
    value: open.during({ rows, joins: own }, () =>
      Folded(rows, TermOf(rows), ahead, own, context),
    ),
    readsRow: context.readsOuterRow,
  }));
  rows.joins.push(...own);
  const read = SetProjection({ ...rows, aggregated: true }, value);
  if (readsRow) {
    read.where.push(SameTerms(TermsOf(rows), terms, context));
    const subselect = { sql: sql`(${Render(read)})`, type: value.type };
    return FoldedValues(subselect, mapped, context);
  }
  const { nullSafeKey } = context.dialect.sql.rows;
  const keysOf = ({ groupBy }: Relation) =>
    nullSafeKey ? groupBy.map((term) => nullSafeKey(term.sql, term.type)) : [];
  const { relation: perGroup, columns } = NestedBeside(
    read,
    [...TermsOf(rows), ...keysOf(rows)],
    "_group",
    context,
  );
  const keys = columns.slice(terms.length);
  const on = [
    ...keysOf(folded).map((key, index) => sql`${keys[index]} = ${key}`),
    SameTerms(columns.slice(0, terms.length), terms, context),
  ];
  joins.push(
    JoinOn(
      "LEFT JOIN",
      FromItem(perGroup.from, perGroup.alias),
      join(on, sql` AND `),
    ),
  );
  return FoldedValues(CurrentValue(perGroup), mapped, context);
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
  const terms = TermsOf(grouped);
  const rows = GroupedAgain(grouped, context);
  const columns = TermsOf(rows);
  const syntax = context.dialect.sql.rows;
  if (syntax.anyRow) {
    const own = held ?? terms.map((term) => syntax.termOfGroup(term));
    rows.having = [syntax.anyRow(SameTerms(columns, own, context))];
  } else {
    rows.where = [SameTerms(columns, held ?? terms, context)];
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
  open: OpenFold,
  context: DecodingContext,
): Compiled {
  const rows = GroupRowsAgain(grouped, held, context);
  return FoldedApart(rows, TermOf(rows), stages, context, open);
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
 * that query instead, rather than an aggregate of the group's select from inside another aggregate,
 * and one read inside a fold of the same rows is {@link SubStreamInFold}.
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
  const open = new OpenFold();
  return (stages) => {
    RefuseStreamRead(key, context);
    return context.foldingGroupRows(key, () => {
      if (open.current) {
        return SubStreamInFold(open.current, stages, open, context);
      }
      if (context.depth > depth) {
        return SubStreamAgain(relation, undefined, stages, open, context);
      }
      const [ahead, mapped] = SplitAtDedup(stages);
      const fold = open.during({ rows: relation, joins }, () =>
        Folded(relation, TermOf(relation), ahead, joins, context),
      );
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
  const open = new OpenFold();
  const unread = [...folds];
  return (stages) => {
    if (open.current) {
      return SubStreamInFold(open.current, stages, open, context);
    }
    if (context.depth > depth) {
      return SubStreamAgain(grouped, terms, stages, open, context);
    }
    const fold = unread.shift();
    assert(fold, "A group's mapper reads as many folds as it did before");
    return FoldedValues(fold, SplitAtDedup(stages)[1], context);
  };
}
