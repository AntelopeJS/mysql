import assert from "node:assert";
import { IsQueryStage } from "@antelopejs/interface-database/common";

import { type Sql, join, sql } from "../../statement";
import type { Dialect } from "../../dialect";
import { type Compiled, Truth } from "./sql";
import { AsJson, ConditionOf, Holds } from "./readings";
import { IsNullJson, ParameterKey } from "./value";
import { Compare, Compared, type Ordering, SameOrAbsent } from "./json";
import { IsJsonBacked, IsOpaque, OPAQUE } from "./types";
import { type CompiledPair, UnifyOperands, WithDefault } from "./coerce";
import {
  AsSource,
  BuildStages,
  DecodeOperand,
  FIRST_OPERAND,
  FieldOf,
  Lift,
  RequireOperand,
  type StageHandler,
  type StageMap,
} from "./stage";
import { IsSubqueryProvider } from "./context";

type Equality = (
  dialect: Dialect,
  value: Compiled,
  other: Compiled,
) => Compiled;

interface EqualityOperator {
  compare: Equality;
  negated: boolean;
}

const BOOLEAN_OPERATORS = {
  and: sql`AND`,
  or: sql`OR`,
};

const ORDERING_OPERATORS = {
  cmp_gt: ">",
  cmp_ge: ">=",
  cmp_lt: "<",
  cmp_le: "<=",
} as const satisfies Record<string, Ordering>;

const ArgStage: StageHandler = (_state, stage, context) => {
  assert(IsQueryStage(stage, "arg"), "The 'arg' stage reads an 'arg' stage");
  const binding = context.arg(ParameterKey(stage.args[FIRST_OPERAND]));
  if (IsSubqueryProvider(binding)) {
    return { current: binding([stage]) };
  }
  return { current: binding };
};

const ConstantStage: StageHandler = (_state, stage, context) => ({
  current: RequireOperand(
    DecodeOperand(stage, FIRST_OPERAND, context),
    stage,
    FIRST_OPERAND,
  ),
});

/**
 * Reads a member of the accumulator: a row's own typed column while the expression still addresses
 * a row, and a member of the JSON value otherwise.
 */
const ObjIndexStage: StageHandler = (state, stage, context) => ({
  current: FieldOf(AsSource(state, context.dialect), stage, context),
});

/**
 * The fallback a value takes when it is null, at whatever type the two of them meet. Not
 * `Defaulted`: this default is an alternative value, not one of the column's type.
 */
const DefaultStage = Lift((value, args, _stage, context) =>
  WithDefault(context.dialect, value, args[FIRST_OPERAND], () =>
    context.nextAlias(),
  ),
);

/**
 * Negates a condition the way JavaScript's `!` does, where the operand may be neither true nor
 * false: `NOT NULL` is NULL and would drop the row, so `IS NOT TRUE` is the total spelling.
 */
const NotStage = Lift((value, _args, _stage, { dialect }) =>
  Truth(dialect, dialect.sql.scalar.logic.untrue(Holds(dialect, value))),
);

/** `and` or `or`. The connective over the sides' `holds` is true on the rows it is true on over their `sql`. */
function BooleanStage(operator: Sql): StageHandler {
  return Lift((value, args, stage, context) => {
    const other = RequireOperand(args[FIRST_OPERAND], stage, FIRST_OPERAND);
    const dialect = context.dialect;
    const holds =
      value.holds || other.holds
        ? sql`(${Holds(dialect, value)} ${operator} ${Holds(dialect, other)})`
        : undefined;
    return Truth(
      dialect,
      sql`(${ConditionOf(dialect, value)} ${operator} ${ConditionOf(dialect, other)})`,
      holds,
    );
  });
}

/** A test that holds only where the native columns a pair compares bare hold a value a read answers. */
function WherePresent(pair: CompiledPair, test: Sql): Sql {
  return pair.present ? sql`(${pair.present} AND ${test})` : test;
}

/**
 * The comparison of a text read out of JSON with the other operand, through the read's one-read
 * texts. One of them is the read's text wherever the read is not SQL NULL, so this holds wherever
 * the typed comparison does, and it rejects most rows before the typed read reads the value twice.
 * None where a key column serves the comparison or an operand is a native column.
 */
function TextBound(
  dialect: Dialect,
  pair: CompiledPair,
  operator: Ordering,
): Sql | undefined {
  const { left, right, type } = pair;
  if (type.kind !== "text" || left.key || right.key || pair.converted) {
    return undefined;
  }
  const texts = left.texts ?? right.texts;
  if (!texts) {
    return undefined;
  }
  const compare = (text: Sql) =>
    left.texts
      ? Compared(dialect, { sql: text, type }, right, operator)
      : Compared(dialect, left, { sql: text, type }, operator);
  const other = left.texts ? right : left;
  return (
    dialect.sql.json.texts?.mayHold?.(
      texts,
      compare,
      operator === "=" ? other.sql : undefined,
    ) ?? sql`(${join(texts.map(compare), sql` OR `)})`
  );
}

/** The equality on the column a side is stored in, which an index of that column serves. */
function StoredBound(pair: CompiledPair): Sql | undefined {
  const { left, right } = pair;
  const stored = left.stored ?? right.stored;
  if (!stored) {
    return undefined;
  }
  const other = left.stored ? right : left;
  return sql`${stored.present} AND ${stored.column} = ${other.sql}`;
}

function Comparison(
  dialect: Dialect,
  value: Compiled,
  other: Compiled,
  operator: Ordering,
): Compiled {
  const pair = UnifyOperands(dialect, value, other, operator);
  const compared = WherePresent(
    pair,
    Compare(dialect, pair.left, pair.right, operator),
  );
  const bound =
    (operator === "=" ? StoredBound(pair) : undefined) ??
    TextBound(dialect, pair, operator);
  return Truth(dialect, compared, bound && sql`(${bound} AND ${compared})`);
}

/** `value.eq(other)` between two operands that are both values, neither of them `null`. */
export const Identical: Equality = (dialect, value, other) =>
  Comparison(dialect, value, other, "=");

/**
 * Operands for an inequality, the one comparison that must answer for a value it cannot read.
 * Exactly one bottom-typed side compares as JSON, where no type guard can reject the other.
 */
function Distinguishable(
  dialect: Dialect,
  value: Compiled,
  other: Compiled,
): CompiledPair {
  if (IsOpaque(value.type) === IsOpaque(other.type)) {
    return UnifyOperands(dialect, value, other);
  }
  return {
    left: AsJson(dialect, value),
    right: AsJson(dialect, other),
    type: OPAQUE,
  };
}

/**
 * Compares two values for inequality, keeping a row whose operand is null or absent: `<>` is NULL
 * whenever either side is, so the negated null-safe equality is the total spelling.
 *
 * Against a converted operand it is the complement of equality instead: the conversion answers
 * NULL for a value the column's type cannot hold, and a null-safe test would then drop every row
 * whose column is NULL too.
 */
const Distinct: Equality = (dialect, value, other) => {
  const pair = Distinguishable(dialect, value, other);
  if (pair.converted) {
    const same = sql`(${Compared(dialect, pair.left, pair.right, "=")})`;
    return Truth(
      dialect,
      dialect.sql.scalar.logic.untrue(WherePresent(pair, same)),
    );
  }
  const same = IsJsonBacked(pair.type)
    ? dialect.sql.json.same(pair.left.sql, pair.right.sql)
    : SameOrAbsent(dialect, pair.left, pair.right);
  return Truth(dialect, sql`(NOT ${same})`);
};

const EQUALITY_OPERATORS = {
  eq: { compare: Identical, negated: false },
  ne: { compare: Distinct, negated: true },
} satisfies Record<string, EqualityOperator>;

/**
 * A JSON null is not SQL NULL, and a declared column holding SQL NULL is not a JSON null, so a
 * comparison against `null` reads both spellings rather than unify toward the operand's type.
 */
function NullTest(
  dialect: Dialect,
  value: Compiled,
  negated: boolean,
): Compiled {
  const test = IsJsonBacked(value.type)
    ? dialect.sql.json.absent(value.sql)
    : sql`(${value.sql} IS NULL)`;
  return Truth(dialect, negated ? sql`(NOT ${test})` : test);
}

function EqualityStage(operator: EqualityOperator): StageHandler {
  return Lift((value, args, stage, context) => {
    const dialect = context.dialect;
    const other = RequireOperand(args[FIRST_OPERAND], stage, FIRST_OPERAND);
    if (IsNullJson(dialect, other)) {
      return NullTest(dialect, value, operator.negated);
    }
    if (IsNullJson(dialect, value)) {
      return NullTest(dialect, other, operator.negated);
    }
    return operator.compare(dialect, value, other);
  });
}

function OrderingStage(operator: Ordering): StageHandler {
  return Lift((value, args, stage, context) =>
    Comparison(
      context.dialect,
      value,
      RequireOperand(args[FIRST_OPERAND], stage, FIRST_OPERAND),
      operator,
    ),
  );
}

export const CORE_STAGES: StageMap = {
  arg: ArgStage,
  constant: ConstantStage,
  default: DefaultStage,
  not: NotStage,
  obj_index: ObjIndexStage,
  ...BuildStages(BOOLEAN_OPERATORS, BooleanStage),
  ...BuildStages(EQUALITY_OPERATORS, EqualityStage),
  ...BuildStages(ORDERING_OPERATORS, OrderingStage),
};
