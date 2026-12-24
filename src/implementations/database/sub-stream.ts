import assert from "node:assert";
import type { QueryStage } from "@antelopejs/interface-database/common";

import type { Dialect } from "../../dialect";
import { type Sql, join, sql } from "../../statement";
import { ArrayOf, FLOAT, OPAQUE } from "./types";
import { Collected } from "./json";
import { AsJson, Holds } from "./readings";
import type { Compiled } from "./sql";
import { DecodeFunction, RecordedLambda } from "./value";
import { FIRST_OPERAND, RequireOperand } from "./stage";
import type { DecodingContext, SubqueryProvider } from "./context";
import { JsonRowSource, type RowSource } from "./row-source";
import {
  type Aggregation,
  Deduplicable,
  DISTINCT_VALUES,
  DistinctTally,
  Maximum,
  Mean,
  Minimum,
  NamedField,
  Tally,
  Total,
} from "./stages-aggregate";
import {
  Anchored,
  CurrentValue,
  type Lift,
  LiftInto,
  type Relation,
  SetProjection,
} from "./relation";
import {
  FromItem,
  JoinOn,
  Nested,
  NestedBeside,
  Numbered,
  Render,
} from "./render";
import { ReadBack } from "./wrap";

/**
 * What a sub-stream has reduced a group's rows to so far: what one row yields, how a field name
 * resolves against it, and a pending dedup and condition only the terminal after them can spend.
 *
 * `source` is carried beside `value` so a named field still reaches the table's own typed column,
 * and `sum("age")` inside a group is the text `SUM(t0.age)` outside one.
 */
interface SubStream {
  source: RowSource;
  value: Compiled;
  distinct: boolean;
  /** How an aggregate reads a value that holds a subselect; absent where it takes one. */
  lift?: Lift;
  /** What a row must meet for the terminal to take it; absent where no `filter` ran. */
  kept?: Sql;
  /** The group's first term, a column of the group's rows or a value computed from them. */
  term: Sql;
  /**
   * The term once a `map` has made the value something that may read no column of the group's
   * rows, which ties an aggregate of the value to them; absent before any `map`.
   */
  anchor?: Sql;
}

/** One step of a sub-stream fold: a state continues it, a {@link Compiled} ends it. */
type SubStreamStage = (
  state: SubStream,
  stage: QueryStage,
  context: DecodingContext,
) => SubStream | Compiled;

/** `value` tied to the group's rows once a `map` may have left it reading none of them. */
function Kept(
  anchor: Sql | undefined,
  value: Compiled,
  context: DecodingContext,
): Compiled {
  return anchor === undefined
    ? value
    : Anchored(context.dialect, anchor, value);
}

/** What an aggregate reads: the field it named, or whatever the sub-stream currently yields. */
function Operand(
  state: SubStream,
  stage: QueryStage,
  context: DecodingContext,
): Compiled {
  const field = NamedField(stage);
  return Kept(
    state.anchor,
    field === undefined ? state.value : state.source.field(field),
    context,
  );
}

/** A new value and the source that addresses it, which is what a projection is one level up. */
function Revalued(
  state: SubStream,
  value: Compiled,
  context: DecodingContext,
): SubStream {
  return {
    ...state,
    source: new JsonRowSource(context.dialect, value),
    value,
  };
}

const MapSubStream: SubStreamStage = (state, stage, context) => {
  const body = DecodeFunction(RecordedLambda(stage, FIRST_OPERAND), context, [
    state.source,
  ]);
  return {
    ...Revalued(state, RequireOperand(body, stage, FIRST_OPERAND), context),
    anchor: state.term,
  };
};

const FilterSubStream: SubStreamStage = (state, stage, context) => {
  assert(
    !state.distinct,
    "The 'filter' stage cannot follow a 'distinct' in a group's sub-stream: filter the rows first",
  );
  const body = DecodeFunction(RecordedLambda(stage, FIRST_OPERAND), context, [
    state.source,
  ]);
  const test = sql`(${Holds(context.dialect, RequireOperand(body, stage, FIRST_OPERAND))})`;
  return { ...state, kept: state.kept ? sql`${state.kept} AND ${test}` : test };
};

/**
 * The value a pending dedup compares, where a count or the collected array spends it. A sum or an
 * average takes the value itself, since `SUM(DISTINCT)` already finds -0 equal to 0 and a decimal
 * column stays exact.
 */
function Deduped(
  state: SubStream,
  context: DecodingContext,
): Compiled | undefined {
  return state.distinct
    ? Kept(state.anchor, Deduplicable(context.dialect, state.value), context)
    : undefined;
}

const DistinctSubStream: SubStreamStage = (state, stage, context) => {
  const deduped: SubStream = { ...state, distinct: true };
  const field = NamedField(stage);
  if (field === undefined) {
    return deduped;
  }
  return Revalued(deduped, state.source.field(field), context);
};

/**
 * The one terminal that reads the *presence* of a row. A field-less count counts the group's rows
 * however they were mapped, since `COUNT(<expr>)` skips NULLs; only a pending dedup makes the value
 * the thing counted, and a field named on the count itself supersedes that dedup. The rows are
 * counted through the group's term rather than as `COUNT(*)`, which reads no column and so runs in
 * whichever query it is written in, such as the subquery of an array stage.
 */
const CountSubStream: SubStreamStage = (state, stage, context) => {
  const dialect = context.dialect;
  const field = NamedField(stage);
  if (field !== undefined) {
    return Tally(dialect, Operand(state, stage, context), {
      ...state,
      ...DISTINCT_VALUES,
    });
  }
  const row = Anchored(dialect, state.term, { sql: sql`1`, type: FLOAT });
  const deduped = Deduped(state, context);
  return deduped
    ? DistinctTally(
        dialect,
        Lifted(state, deduped.sql),
        KeptRows(state, dialect),
        row.sql,
      )
    : Tally(dialect, row, state);
};

function AggregateSubStream(aggregate: Aggregation): SubStreamStage {
  return (state, stage, context) =>
    aggregate(context.dialect, Operand(state, stage, context), state);
}

/**
 * The stages a sub-stream accepts. A sub-stream either reduces its group to one value through one
 * of the five aggregates the whole stream uses, or it is still a stream at the end, the bare
 * parameter or a `filter`, `map` or `distinct` of it, and answers the group's rows as one JSON array.
 */
const SUB_STREAM_STAGES = new Map<string, SubStreamStage>([
  ["filter", FilterSubStream],
  ["map", MapSubStream],
  ["distinct", DistinctSubStream],
  ["count", CountSubStream],
  ["sum", AggregateSubStream(Total)],
  ["avg", AggregateSubStream(Mean)],
  ["min", AggregateSubStream(Minimum)],
  ["max", AggregateSubStream(Maximum)],
]);

function IsTerminal(step: SubStream | Compiled): step is Compiled {
  return "sql" in step;
}

/** The rows a relation reads, before any of its grouping, order, dedup or lock. */
function RowsOf(relation: Relation): Relation {
  return {
    ...relation,
    joins: [...relation.joins],
    where: [...relation.where],
    groupBy: [],
    having: [],
    orderBy: [],
    aggregated: false,
    distinct: false,
    locked: false,
  };
}

/**
 * Joins the group's rows to a number per value of `element`: the distinct values of the rows, each
 * numbered, where the engine's own comparison decides which values are one. A row whose element is
 * absent meets the number of the absent element, which no JSON null shares.
 */
function ValueNumbers(rows: Relation, element: Sql, context: DecodingContext) {
  const values = SetProjection(
    { ...RowsOf(rows), distinct: true },
    { sql: element, type: OPAQUE },
  );
  const { relation, rowNumber } = Numbered(Nested(values, context), context);
  return {
    join: JoinOn(
      "LEFT JOIN",
      FromItem(relation.from, relation.alias),
      context.dialect.sql.json.same(CurrentValue(relation).sql, element),
    ),
    number: rowNumber,
  };
}

function Lifted({ lift }: SubStream, value: Sql): Sql {
  return lift ? lift(value) : value;
}

/** The condition a `filter` left, as an aggregate of the group reads it. */
function KeptRows(state: SubStream, dialect: Dialect): Sql | undefined {
  if (!state.lift || !state.kept) {
    return state.kept;
  }
  const { logic } = dialect.sql.scalar;
  return logic.holds(state.lift(logic.truth(state.kept)));
}

/**
 * The group's rows as one JSON array, deduplicated where a `distinct` is pending. An engine whose
 * aggregate takes no dedup collects one element per number of the values of `rows`, and joins the
 * numbers into `joins` for the group's select to read.
 */
function CollectedRows(
  state: SubStream,
  rows: Relation,
  joins: Sql[],
  context: DecodingContext,
): Compiled {
  const dialect = context.dialect;
  const element = Lifted(
    state,
    AsJson(
      dialect,
      Deduped(state, context) ?? Kept(state.anchor, state.value, context),
    ).sql,
  );
  const kept = KeptRows(state, dialect);
  const type = ArrayOf(state.value.type);
  if (!state.distinct || dialect.sql.json.collectsDistinct) {
    return {
      sql: Collected(dialect, undefined, element, state.distinct, kept),
      type,
    };
  }
  const numbers = ValueNumbers(rows, element, context);
  joins.push(numbers.join);
  return {
    sql: Collected(dialect, numbers.number, element, false, kept),
    type,
  };
}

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

function RefuseSubStreamStage(stage: QueryStage): never {
  throw new Error(
    `The '${stage.stage}' stage cannot appear in a group's sub-stream,` +
      " though it is legal on the query outside the group",
  );
}

function RefuseSecondTerminal(stage: QueryStage): never {
  throw new Error(
    `The '${stage.stage}' stage cannot follow an aggregate in a group's sub-stream,` +
      " since an aggregate may not read another one",
  );
}

function StepSubStream(
  state: SubStream | Compiled,
  stage: QueryStage,
  context: DecodingContext,
): SubStream | Compiled {
  if (IsTerminal(state)) {
    RefuseSecondTerminal(stage);
  }
  const handler = SUB_STREAM_STAGES.get(stage.stage);
  if (!handler) {
    RefuseSubStreamStage(stage);
  }
  return handler(state, stage, context);
}

/** The first term of a group's rows, once the relation is grouped by its terms. */
function TermOf(rows: Relation): Sql {
  const [first] = rows.groupBy;
  assert(first, "A group's sub-stream starts from rows grouped by a term");
  return first.sql;
}

/** What the stages make of the group's `rows`, with the joins they need pushed to `joins`. */
function Folded(
  rows: Relation,
  term: Sql,
  stages: readonly QueryStage[],
  joins: Sql[],
  context: DecodingContext,
): Compiled {
  const seed: SubStream = {
    source: rows.source,
    value: CurrentValue(rows),
    distinct: false,
    lift: LiftInto(joins, context.dialect, () => context.nextAlias()),
    term,
  };
  const folded = stages.reduce<SubStream | Compiled>(
    (state, stage) => StepSubStream(state, stage, context),
    seed,
  );
  return IsTerminal(folded)
    ? folded
    : CollectedRows(folded, rows, joins, context);
}

/** The aggregates that answer the same whether or not a dedup ran ahead of them. */
const EXTREMA: ReadonlySet<string> = new Set(["min", "max"]);

/**
 * The stages up to a `map` of the values a dedup leaves, and those from that `map` on. A `map` reads
 * each distinct value once, so what follows the dedup reads the values rather than the group's rows,
 * unless it is only an extremum of them.
 */
function SplitAtDedup(
  stages: readonly QueryStage[],
): [readonly QueryStage[], readonly QueryStage[]] {
  const dedup = stages.findIndex(({ stage }) => stage === "distinct");
  const after = stages.slice(dedup);
  const map = after.findIndex(({ stage }) => stage === "map");
  const isExtremum =
    EXTREMA.has(stages.at(-1)?.stage ?? "") &&
    after.every(({ stage }) => stage !== "filter");
  return dedup < 0 || map < 0 || isExtremum
    ? [stages, []]
    : [stages.slice(0, dedup + map), after.slice(map)];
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
