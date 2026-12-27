import assert from "node:assert";
import type { QueryStage } from "@antelopejs/interface-database/common";

import type { Dialect } from "../../dialect";
import { type Sql, sql } from "../../statement";
import { ArrayOf, FLOAT, OPAQUE } from "./types";
import { Collected } from "./json";
import { AsJson, Holds } from "./readings";
import type { Compiled } from "./sql";
import { DecodeFunction, RecordedLambda } from "./value";
import { FIRST_OPERAND, RequireOperand } from "./stage";
import type { DecodingContext } from "./context";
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
import { FromItem, JoinOn, Nested, Numbered } from "./render";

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
export function RowsOf(relation: Relation): Relation {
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
  const joined = { ...rows, joins: [...rows.joins, ...joins] };
  const numbers = ValueNumbers(joined, element, context);
  joins.push(numbers.join);
  return {
    sql: Collected(dialect, numbers.number, element, false, kept),
    type,
  };
}

function RefuseSubStreamStage(stage: QueryStage): never {
  throw new Error(
    `The '${stage.stage}' stage cannot appear in a group's sub-stream,` +
      " though it is legal on the query outside the group",
  );
}

export function RefuseSecondTerminal(stage: QueryStage): never {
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

/** The terms a group's rows are grouped by. */
export function TermsOf(rows: Relation): Sql[] {
  return rows.groupBy.map((term) => term.sql);
}

/** The first term of a group's rows, once the relation is grouped by its terms. */
export function TermOf(rows: Relation): Sql {
  const [first] = TermsOf(rows);
  assert(first, "A group's sub-stream starts from rows grouped by a term");
  return first;
}

/** What the stages make of the group's `rows`, with the joins they need pushed to `joins`. */
export function Folded(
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
export function SplitAtDedup(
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
