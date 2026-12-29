import type { QueryStage } from "@antelopejs/interface-database/common";

import { IsOneTerm, type Sql, sql } from "../../statement";
import type { Dialect } from "../../dialect";
import type { Compiled } from "./sql";
import { FLOAT, IsJsonBacked, type SqlType } from "./types";
import { AsFloat, Numeric } from "./readings";
import type { DecodingContext } from "./context";
import type { PipelineStage, PipelineStageMap } from "./pipeline";
import {
  CurrentValue,
  type Lift,
  LiftInto,
  type Relation,
  SetProjection,
} from "./relation";
import { AbsorbOrder } from "./render";
import { HasFlag, type RelationFlag } from "./relation-flags";
import { Prepare } from "./wrap";
import { Assert, IsString } from "./guards";
import { OptionsOf } from "./utils";

/**
 * An aggregate reads whichever rows the relation has already selected. `ordered` is deliberately
 * absent: an ordering cannot change an aggregate, so the terms clear.
 */
const AGGREGATE_BLOCKERS: readonly RelationFlag[] = [
  "projection",
  "limit",
  "offset",
  "distinct",
  "aggregated",
];

/**
 * What an aggregate takes of its rows, which a group's sub-stream leaves pending: the *distinct*
 * values alone, or the rows that meet a condition. `min` and `max` take a dedup harmlessly, since it
 * cannot move an extremum.
 */
interface AggregatedRows {
  readonly distinct?: boolean;
  readonly kept?: Sql;
  readonly lift?: Lift;
}

export type Aggregation = (
  dialect: Dialect,
  operand: Compiled,
  rows?: AggregatedRows,
) => Compiled;

/**
 * The field an aggregate reads, or nothing for the whole-value reading. A name that is present and
 * not a string is a malformed stage, and reading it as absent would answer a different question. A
 * group's sub-stream reads the same option off the same stages, so it reads it through here.
 */
export function NamedField(stage: QueryStage): string | undefined {
  const field: unknown = OptionsOf(stage)?.field;
  if (field === undefined) {
    return undefined;
  }
  Assert(
    IsString(field),
    () => `The '${stage.stage}' stage was given a field that is not a name`,
  );
  return field;
}

/** What an aggregate reads: the named field through the relation's own source, else its value. */
function Operand(relation: Relation, stage: QueryStage): Compiled {
  const field = NamedField(stage);
  return field === undefined
    ? CurrentValue(relation)
    : relation.source.field(field);
}

const SUM = sql`SUM`;
const AVG = sql`AVG`;
const MIN = sql`MIN`;
const MAX = sql`MAX`;
const COUNT = sql`COUNT`;

/** The one spelling of an aggregate call, and the one owner of its `DISTINCT` prefix. */
function Applied(
  dialect: Dialect,
  func: Sql,
  argument: Sql,
  { distinct, kept, lift }: AggregatedRows = {},
): Sql {
  const call = (operand: Sql) => {
    const read = lift ? lift(operand) : operand;
    return distinct ? sql`${func}(DISTINCT ${read})` : sql`${func}(${read})`;
  };
  return kept
    ? dialect.sql.rows.aggregateOf(call, argument, kept)
    : call(argument);
}

/** ReQL's sum of an empty stream is 0, where `SUM` over no row is NULL. */
export const Total: Aggregation = (dialect, operand, rows) =>
  AsFloat(
    dialect,
    sql`COALESCE(${Applied(dialect, SUM, Reduced(dialect, operand).sql, rows)}, 0)`,
  );

export const Mean: Aggregation = (dialect, operand, rows) => {
  const { sql: number, type } = Reduced(dialect, operand);
  const applied = (func: Sql) => Applied(dialect, func, number, rows);
  const isDivided =
    dialect.sql.rows.meanSumsSquares &&
    type.kind === "float" &&
    IsOneTerm(number) &&
    !operand.native?.exact;
  return AsFloat(
    dialect,
    isDivided ? sql`(${applied(SUM)} / ${applied(COUNT)})` : applied(AVG),
  );
};

/**
 * The number an aggregate reduces. An external column of an exact numeric type is read as itself, so
 * a total stays exact and the column's index answers an extremum.
 */
function Reduced(dialect: Dialect, operand: Compiled): Compiled {
  return operand.native?.exact
    ? { sql: operand.native.exact, type: operand.type }
    : Numeric(dialect, operand);
}

/** The kinds an extremum compares as themselves; any other operand is compared as a number. */
const ORDERED_KINDS: ReadonlySet<SqlType["kind"]> = new Set([
  "text",
  "float",
  "timestamp",
]);

/**
 * `min` and `max` over the kinds that order as themselves, and over a numeric reading of the rest,
 * which is the answer `arr_min`/`arr_max` give. The result keeps the operand's type, and only a
 * number is read as a double, once, after every row has been reduced to it.
 */
function Extremum(func: Sql): Aggregation {
  return (dialect, operand, rows) => {
    const isOrdered =
      ORDERED_KINDS.has(operand.type.kind) && !operand.native?.exact;
    const ordered = isOrdered ? operand : Reduced(dialect, operand);
    const applied = Applied(dialect, func, ordered.sql, rows);
    return ordered.type.kind === "float"
      ? AsFloat(dialect, applied)
      : { sql: sql`(${applied})`, type: ordered.type };
  };
}

export const Minimum: Aggregation = Extremum(MIN);

export const Maximum: Aggregation = Extremum(MAX);

/**
 * Counts the values of an operand that are not SQL NULL. The engine's count is an integer the driver
 * hands back as text, so it is read as a double.
 */
export const Tally: Aggregation = (dialect, operand, rows) =>
  AsFloat(dialect, Applied(dialect, COUNT, operand.sql, rows));

/** Moves the relation into value mode over the one row an aggregate yields, clearing the order. */
function SetAggregate(relation: Relation, value: Compiled): Relation {
  const aggregate = SetProjection(relation, value);
  AbsorbOrder(aggregate);
  aggregate.single = true;
  aggregate.alwaysAnswers = true;
  aggregate.aggregated = true;
  return aggregate;
}

function LiftOf(
  relation: Relation,
  context: DecodingContext,
): Lift | undefined {
  return LiftInto(relation.joins, context.dialect, () => context.nextAlias());
}

function AggregateStage(aggregate: Aggregation): PipelineStage {
  return (relation, stage, context) => {
    const prepared = Prepare(relation, AGGREGATE_BLOCKERS, context);
    return SetAggregate(
      prepared,
      aggregate(context.dialect, Operand(prepared, stage), {
        lift: LiftOf(prepared, context),
      }),
    );
  };
}

/** What blocks counting a dedup's values in the select that dedups them. */
const DEDUP_COUNT_BLOCKERS: readonly RelationFlag[] = [
  "limit",
  "offset",
  "aggregated",
];

const EVERY_ROW = sql`*`;

/**
 * The number of distinct values, SQL NULL counted as one of them as a dedup keeps it, in the select
 * that reads the rows rather than over a derived table of the dedup. `row` is a value no row lacks,
 * for rows that `kept` tells apart.
 */
export function DistinctTally(
  dialect: Dialect,
  value: Sql,
  kept?: Sql,
  row: Sql = EVERY_ROW,
): Compiled {
  const rows = Applied(dialect, COUNT, row, { kept });
  const present = Applied(dialect, COUNT, value, { kept });
  const distinct = Applied(dialect, COUNT, value, { kept, distinct: true });
  return AsFloat(
    dialect,
    sql`${distinct} + (CASE WHEN ${rows} > ${present} THEN 1 ELSE 0 END)`,
  );
}

/** A value as a distinct count tells it from every other the dedup keeps apart from it. */
export function Apart(dialect: Dialect, value: Compiled): Compiled {
  const { distinctText } = dialect.sql.scalar;
  return value.type.kind === "text" && distinctText
    ? { sql: distinctText(value.sql), type: value.type }
    : value;
}

/** What a count of a field answers: the contract asserts `count("car")` against `new Set(cars).size`. */
export const CountedValues: Aggregation = (dialect, operand, rows) =>
  Tally(dialect, Apart(dialect, Deduplicable(dialect, operand)), {
    ...rows,
    distinct: true,
  });

/** The one aggregate that reads the *presence* of its field rather than the field. */
const CountStage: PipelineStage = (relation, stage, context) => {
  const field = NamedField(stage);
  const deduped = relation.distinct ? relation.projection : undefined;
  if (
    context.dialect.sql.rows.countsDistinct &&
    field === undefined &&
    deduped &&
    !HasFlag(relation, DEDUP_COUNT_BLOCKERS)
  ) {
    relation.distinct = false;
    const lift = LiftOf(relation, context);
    return SetAggregate(
      relation,
      DistinctTally(context.dialect, lift ? lift(deduped.sql) : deduped.sql),
    );
  }
  const readsRows =
    field === undefined &&
    relation.orderBy.length === 0 &&
    !HasFlag(relation, VALUE_DISTINCT_BLOCKERS);
  const prepared = readsRows
    ? relation
    : Prepare(relation, AGGREGATE_BLOCKERS, context);
  const counted =
    field === undefined
      ? AsFloat(context.dialect, sql`COUNT(*)`)
      : CountedValues(context.dialect, prepared.source.field(field), {
          lift: LiftOf(prepared, context),
        });
  return SetAggregate(prepared, counted);
};

/**
 * A dedup of the whole value dedups the select list, which a plain projection already is, so the
 * projection stays in the select that filters the rows. A subquery that reads its outer row then
 * keeps that read out of a derived table, which MariaDB cannot correlate.
 */
const VALUE_DISTINCT_BLOCKERS: readonly RelationFlag[] =
  AGGREGATE_BLOCKERS.filter((flag) => flag !== "projection");

/**
 * Dedups the relation, on one named field or on whole rows. A named field also becomes the
 * projection; either way the relation stays a stream.
 *
 * A dedup promises no order, and both engines drop the order of a derived table that a `DISTINCT`
 * reads, so the dedup drops the order before it in the select that reads the rows: `SELECT
 * DISTINCT … ORDER BY` a term outside the select list is refused.
 */
const DistinctStage: PipelineStage = (relation, stage, context) => {
  const field = NamedField(stage);
  const blockers =
    field === undefined ? VALUE_DISTINCT_BLOCKERS : AGGREGATE_BLOCKERS;
  const prepared = Prepare(relation, blockers, context);
  AbsorbOrder(prepared);
  const value =
    field === undefined ? prepared.projection : prepared.source.field(field);
  const deduped = value && Deduplicable(context.dialect, value);
  const { textSize } = context.dialect.sql.scalar;
  if (deduped?.type.kind === "text" && textSize) {
    return OnePerText(prepared, deduped, textSize, context);
  }
  prepared.distinct = true;
  return deduped === undefined || deduped === prepared.projection
    ? prepared
    : SetProjection(prepared, deduped);
};

/** A dedup of texts that a `SELECT DISTINCT` would merge where they differ in the spaces they end with. */
function OnePerText(
  relation: Relation,
  value: Compiled,
  textSize: (text: Sql) => Sql,
  context: DecodingContext,
): Relation {
  const lift = LiftOf(relation, context);
  const text = { sql: lift ? lift(value.sql) : value.sql, type: value.type };
  relation.groupBy.push(text, { sql: textSize(text.sql), type: FLOAT });
  const grouped = SetProjection(relation, text);
  grouped.aggregated = true;
  return grouped;
}

/**
 * The value a dedup compares, which `eq` finds equal exactly where the dedup keeps one of them: a
 * declared number with a negative zero read as 0, or a JSON value, a declared list or object
 * included, with each number in one spelling. A value of any other type cannot be a number spelled
 * two ways.
 */
export function Deduplicable(dialect: Dialect, value: Compiled): Compiled {
  if (value.type.kind === "float") {
    return {
      sql: dialect.sql.scalar.canonicalFloat(value.sql),
      type: value.type,
    };
  }
  if (IsJsonBacked(value.type)) {
    return {
      sql: dialect.sql.json.canonicalNumber(value.sql),
      type: value.type,
    };
  }
  return value;
}

/**
 * The stages that reduce a stream to one value, and the one that dedups it. The reductions are
 * exported already applied, because a group's sub-stream reduces each group's rows with the same
 * five and must reduce them the same way.
 */
export const AGGREGATE_STAGES: PipelineStageMap = {
  sum: AggregateStage(Total),
  avg: AggregateStage(Mean),
  min: AggregateStage(Minimum),
  max: AggregateStage(Maximum),
  count: CountStage,
  distinct: DistinctStage,
};
