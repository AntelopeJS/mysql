import type { QueryStage } from "@antelopejs/interface-database/common";

import type { Dialect } from "../../dialect";
import type { ScalarConstant, ScalarKind, Walk } from "../../dialect/sql-types";
import { type Sql, join, sql } from "../../statement";
import { Cast } from "./coerce";
import { type Compiled, Truth } from "./sql";
import { Collecting, Contains } from "./json";
import { Expected, Guarded, GuardedList } from "./json-guard";
import type { ListMember, Member } from "./member";
import { DecodeFunction, RecordedLambda } from "./value";
import type { DecodingContext } from "./context";
import { BOOL, FLOAT, IsJsonBacked, OPAQUE, type SqlType } from "./types";
import { AsFloat, AsJson, Holds, Numeric, ORDERED_KINDS } from "./readings";
import {
  BuildStages,
  FIRST_OPERAND,
  Lift,
  LiftRaw,
  RequireOperand,
  SECOND_OPERAND,
  type StageHandler,
  type StageMap,
} from "./stage";

/** What a list's length answers, which is read only where the operand is a list. */
type Measure = (dialect: Dialect, length: Sql) => Compiled;

type ElementReading = (elem: SqlType) => SqlType;

interface Reducer {
  reduce: (target: Sql) => Sql;
  reading: ElementReading;
}

/** Where the array begins: a bound below it counts from the end, and cannot reach past it. */
const ARRAY_ORIGIN = sql`0`;

function ElementType(type: SqlType): SqlType {
  return type.kind === "array" ? type.elem : OPAQUE;
}

/** A list, and the rows over its elements, named by a fresh alias. */
function Elements(value: Compiled, context: DecodingContext) {
  const list = Expected(context.dialect, value, "array");
  const walk = context.dialect.sql.json.walk(
    "elements",
    list.sql,
    context.nextAlias(),
  );
  return { list, walk };
}

function Element(dialect: Dialect, walk: Walk, type: SqlType): Compiled {
  return Cast(dialect, { sql: walk.value, type: OPAQUE }, type);
}

const MEASURES = {
  arr_count: (dialect, length) => AsFloat(dialect, length),
  arr_empty: (dialect, length) => ({
    sql: dialect.sql.scalar.logic.decided(sql`(${length} = 0)`),
    type: BOOL,
  }),
} satisfies Record<string, Measure>;

function MeasureStage(measure: Measure): StageHandler {
  return LiftRaw((value, _stage, context) => {
    const dialect = context.dialect;
    const list = Expected(dialect, value, "array");
    const measured = measure(dialect, dialect.sql.json.length(list.sql));
    return { sql: Guarded(list, measured.sql), type: measured.type };
  });
}

const IndexStage = Lift((value, args, stage, context) => {
  const dialect = context.dialect;
  const list = Expected(dialect, value, "array");
  const key = RequireOperand(args[FIRST_OPERAND], stage, FIRST_OPERAND);
  const item: Compiled = {
    sql: dialect.sql.json.at(list.sql, Numeric(dialect, key).sql),
    type: OPAQUE,
  };
  const element = Cast(dialect, item, ElementType(value.type));
  return { sql: Guarded(list, element.sql), type: element.type };
});

/**
 * A member of a list as a constant of each kind. A number past `Number.MAX_SAFE_INTEGER` is none,
 * because JSON compares its digits, which an engine and JavaScript can spell differently.
 */
const CONSTANTS: Record<
  ScalarKind,
  (member: Member) => ScalarConstant | undefined
> = {
  text: (member) => (member.kind === "text" ? member.value : undefined),
  float: (member) =>
    member.kind === "number" &&
    Math.abs(member.value) <= Number.MAX_SAFE_INTEGER
      ? member.value
      : undefined,
  bool: (member) => (member.kind === "boolean" ? member.value : undefined),
  timestamp: (member) =>
    member.kind === "date" && !Number.isNaN(member.value.getTime())
      ? member.value
      : undefined,
};

/** Whether a list holds a value, where the engine tests it as a scalar and every member has its kind. */
function Listed(
  dialect: Dialect,
  list: ListMember | undefined,
  { sql: value, type }: Compiled,
): Sql | undefined {
  const { isListed } = dialect.sql.scalar;
  if (!isListed || !list || IsJsonBacked(type)) {
    return undefined;
  }
  const constants = list.items().map(CONSTANTS[type.kind]);
  return constants.every((constant) => constant !== undefined)
    ? isListed(value, constants, type.kind)
    : undefined;
}

const IncludesStage = Lift((value, args, stage, context) => {
  const dialect = context.dialect;
  const other = RequireOperand(args[FIRST_OPERAND], stage, FIRST_OPERAND);
  return Truth(
    dialect,
    Listed(dialect, value.list, other) ??
      Contains(dialect, AsJson(dialect, value), AsJson(dialect, other)),
  );
});

/**
 * One slice bound as an ordinal, counted back from the array's own length when it is negative.
 * Truncation is what makes a fractional bound agree with `Array.prototype.slice`.
 */
function FromEnd(dialect: Dialect, json: Sql, bound: Sql): Sql {
  const { json: syntax, scalar } = dialect.sql;
  const truncated = scalar.truncate(bound);
  const counted = scalar.greatest(
    sql`${syntax.length(json)} + ${truncated}`,
    ARRAY_ORIGIN,
  );
  return sql`(CASE WHEN ${truncated} < ${ARRAY_ORIGIN} THEN ${counted} ELSE ${truncated} END)`;
}

function Bounds(
  dialect: Dialect,
  json: Sql,
  ordinal: Sql,
  start: Compiled,
  end: Compiled | undefined,
): Sql {
  const low = FromEnd(dialect, json, Numeric(dialect, start).sql);
  const bounds = [sql`${ordinal} > ${low}`];
  if (end) {
    const high = FromEnd(dialect, json, Numeric(dialect, end).sql);
    bounds.push(sql`${ordinal} <= ${high}`);
  }
  return sql`(${join(bounds, sql` AND `)})`;
}

const SliceStage = Lift((value, args, stage, context) => {
  const dialect = context.dialect;
  const { list, walk } = Elements(value, context);
  const start = RequireOperand(args[FIRST_OPERAND], stage, FIRST_OPERAND);
  const bounds = Bounds(
    dialect,
    list.sql,
    walk.ordinal,
    start,
    args[SECOND_OPERAND],
  );
  const collected = walk.aggregate(
    walk.value,
    Collecting(dialect, walk),
    bounds,
  );
  return GuardedList(list, collected, ElementType(value.type));
});

/** The body of a recorded lambda, compiled with its parameter bound to one element of the walk. */
function ElementBody(
  value: Compiled,
  walk: Walk,
  stage: QueryStage,
  context: DecodingContext,
): Compiled {
  const element = Element(context.dialect, walk, ElementType(value.type));
  const body = DecodeFunction(RecordedLambda(stage, FIRST_OPERAND), context, [
    element,
  ]);
  return RequireOperand(body, stage, FIRST_OPERAND);
}

const MapStage = LiftRaw((value, stage, context) => {
  const dialect = context.dialect;
  const { list, walk } = Elements(value, context);
  const body = context.mappingElements(() =>
    ElementBody(value, walk, stage, context),
  );
  const collected = walk.aggregate(
    AsJson(dialect, body).sql,
    Collecting(dialect, walk),
  );
  return GuardedList(list, collected, body.type);
});

const FilterStage = LiftRaw((value, stage, context) => {
  const dialect = context.dialect;
  const { list, walk } = Elements(value, context);
  const kept = Holds(dialect, ElementBody(value, walk, stage, context));
  const collected = walk.aggregate(walk.value, Collecting(dialect, walk), kept);
  return GuardedList(list, collected, ElementType(value.type));
});

const AS_NUMBER: ElementReading = () => FLOAT;
const AS_COMPARABLE: ElementReading = (elem) =>
  ORDERED_KINDS[elem.kind] ?? FLOAT;

const REDUCERS = {
  arr_sum: {
    reduce: (target) => sql`COALESCE(SUM(${target}), 0)`,
    reading: AS_NUMBER,
  },
  arr_avg: { reduce: (target) => sql`AVG(${target})`, reading: AS_NUMBER },
  arr_min: { reduce: (target) => sql`MIN(${target})`, reading: AS_COMPARABLE },
  arr_max: { reduce: (target) => sql`MAX(${target})`, reading: AS_COMPARABLE },
} satisfies Record<string, Reducer>;

function ReducerStage(reducer: Reducer): StageHandler {
  return LiftRaw((value, _stage, context) => {
    const dialect = context.dialect;
    const { list, walk } = Elements(value, context);
    const element = Element(
      dialect,
      walk,
      reducer.reading(ElementType(value.type)),
    );
    return {
      sql: Guarded(list, walk.aggregate(element.sql, reducer.reduce)),
      type: element.type,
    };
  });
}

/**
 * Array stages.
 *
 * Every one of them except `arr_includes` guards its operand on being a JSON array, because a path
 * and a walk both read a JSON scalar as a one-element list. The type test is NULL for SQL NULL, so
 * the same `CASE` propagates a NULL operand: a real empty array aggregates to `[]`, a non-array
 * yields NULL, and NULL stays NULL.
 *
 * The stages that walk elements are aliased scalar subqueries over the rows of `JSON_TABLE`, each
 * with an alias from `context.nextAlias()`, so two walks in one expression, or one nested inside
 * another, never collide. Every aggregation that builds an array orders by the walk's ordinal.
 * A JSON `null` element reads as SQL NULL inside a walk, and an array built from one reads it
 * back as `null`.
 *
 * - `arr_index` reads the element at the *declared* element type. A position counts from the
 *   start, and a negative one from the end; the contract says only *Position in the array*, so
 *   both are properties of the SQL rather than promises.
 * - `arr_includes` is `MEMBER OF`, with no guard, because a multi-valued index serves it and a
 *   `CASE` would hide it from the planner. It answers true for a JSON scalar equal to the element.
 *   On PostgreSQL, a constant list whose members all have the kind of the element is an `= ANY` over
 *   an array instead, which the server hashes and an index on the element serves.
 * - `arr_slice` translates 0-based end-exclusive bounds onto 1-based ordinals, which is why the
 *   lower bound is a strict `>` and the upper an inclusive `<=`. Either bound counts from the end
 *   when it is negative.
 * - `arr_map` and `arr_filter` bind the element as a `Compiled` argument rather than a row, at the
 *   declared element type, and read their callback raw: it is a recorded lambda, not a value.
 *   `map` carries the body's type into the result; `filter` keeps the element type, and a NULL
 *   predicate drops the element.
 * - `arr_sum`, `arr_avg`, `arr_min` and `arr_max` read each element through the guarded JSON
 *   projection, so an element of the wrong type is NULL and the aggregate skips it. Sum of an
 *   empty array is 0 and average of one is NULL. The comparison type of `min` and `max` is the
 *   declared element type when it is orderable and `float` otherwise.
 */
export const ARRAY_STAGES: StageMap = {
  arr_index: IndexStage,
  arr_includes: IncludesStage,
  arr_slice: SliceStage,
  arr_map: MapStage,
  arr_filter: FilterStage,
  ...BuildStages(MEASURES, MeasureStage),
  ...BuildStages(REDUCERS, ReducerStage),
};
