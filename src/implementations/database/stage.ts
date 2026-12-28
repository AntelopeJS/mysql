import assert from "node:assert";
import type { QueryStage } from "@antelopejs/interface-database/common";

import type { Dialect } from "../../dialect";
import { ident, sql } from "../../statement";
import type { Compiled } from "./sql";
import { IsJsonBacked, TEXT } from "./types";
import { DecodeValue } from "./value";
import { Text } from "./readings";
import type { DecodingContext } from "./context";
import { JsonRowSource, LaidRowSource, type RowSource } from "./row-source";
import { IsString } from "./guards";
import { ClassifyMember, StageOperand } from "./member";
import { OptionsOf } from "./utils";

/**
 * Accumulator threaded through the stages of one expression.
 *
 * `current` is a {@link RowSource} only while the expression is still addressing a row, which is
 * what lets `obj_index` reach a typed column instead of a JSON path. `timezone` is a pending zone
 * recorded by `date_with_timezone` and consumed by the date-part stages.
 */
export interface ExpressionState {
  current?: Compiled | RowSource;
  timezone?: string;
}

export type StageHandler = (
  state: ExpressionState,
  stage: QueryStage,
  context: DecodingContext,
) => ExpressionState;

export type StageMap = Record<string, StageHandler>;

export type ValueStage = (
  value: Compiled,
  args: readonly (Compiled | undefined)[],
  stage: QueryStage,
  context: DecodingContext,
) => Compiled;

export const FIRST_OPERAND = 0;
export const SECOND_OPERAND = 1;

const EMPTY_STATE = "Expression has no value to operate on";

function RequireCurrent(state: ExpressionState): Compiled | RowSource {
  if (!state.current) {
    throw new Error(EMPTY_STATE);
  }
  return state.current;
}

function IsCompiled(current: Compiled | RowSource): current is Compiled {
  return "sql" in current;
}

export function AsValue(state: ExpressionState): Compiled {
  const current = RequireCurrent(state);
  return IsCompiled(current) ? current : current.toJson();
}

export function AsSource(state: ExpressionState, dialect: Dialect): RowSource {
  const current = RequireCurrent(state);
  if (!IsCompiled(current)) {
    return current;
  }
  return current.laid && dialect.sql.rows.mergesPageLast === "queries"
    ? new LaidRowSource(dialect, current, current.laid)
    : new JsonRowSource(dialect, current);
}

export function RequireOperand(
  value: Compiled | undefined,
  stage: QueryStage,
  index: number,
): Compiled {
  if (!value) {
    throw new Error(
      `Stage '${stage.stage}' requires an operand at position ${index}`,
    );
  }
  return value;
}

/** Decodes the operand a stage records at `index`; `undefined` where it records none. */
export function DecodeOperand(
  stage: QueryStage,
  index: number,
  context: DecodingContext,
): Compiled | undefined {
  return DecodeValue(ClassifyMember(StageOperand(stage, index)), context);
}

/**
 * Reads an argument that is a literal list of field *names* rather than a value. Decoding it would
 * bind values no fragment references, so every stage taking a field list reads it through here.
 */
export function FieldNames(
  stage: QueryStage,
  index: number = FIRST_OPERAND,
): string[] {
  const fields: unknown = stage.args[index];
  const named = Array.isArray(fields) && fields.every(IsString);
  if (!named) {
    throw new Error(`Stage '${stage.stage}' requires a list of field names`);
  }
  return fields;
}

interface LookupKeys {
  localKey: string;
  otherKey: string;
}

export function LookupKeysOf(stage: QueryStage): LookupKeys {
  const localKey: unknown = OptionsOf(stage)?.localKey;
  const otherKey: unknown = OptionsOf(stage)?.otherKey;
  assert(
    IsString(localKey) && IsString(otherKey),
    "The 'lookup' stage names the local key and the other key with strings",
  );
  return { localKey, otherKey };
}

/**
 * Adapts a value-level handler into a {@link StageHandler} for a stage whose arguments are all
 * *values*: materializes the accumulator, decodes every argument and drops any pending timezone.
 */
export function Lift(handler: ValueStage): StageHandler {
  return (state, stage, context) => {
    const value = AsValue(state);
    const args = stage.args.map((_, index) =>
      DecodeOperand(stage, index, context),
    );
    return { current: handler(value, args, stage, context) };
  };
}

export type RawValueStage = (
  value: Compiled,
  stage: QueryStage,
  context: DecodingContext,
) => Compiled;

/**
 * {@link Lift} for a stage that reads its arguments raw, because they are not values: a list of
 * field names, a regular expression pattern, a recorded lambda. Same materialization and the same
 * dropping of a pending timezone, and no argument decoded.
 */
export function LiftRaw(handler: RawValueStage): StageHandler {
  return (state, stage, context) => ({
    current: handler(AsValue(state), stage, context),
  });
}

/** Builds one handler per entry of an operator table, so a family declares only its table. */
export function BuildStages<Operator>(
  operators: Record<string, Operator>,
  build: (operator: Operator) => StageHandler,
) {
  const stages: StageMap = {};
  for (const [name, operator] of Object.entries(operators)) {
    stages[name] = build(operator);
  }
  return stages;
}

/**
 * Resolves the field a stage names against a row source, branching on the **raw** argument: a
 * literal name goes to `field`, which keeps `key("price")` a typed column an index can serve, and
 * only a recorded expression falls through to the dynamic lookup out of a materialized document.
 */
export function FieldOf(
  source: RowSource,
  stage: QueryStage,
  context: DecodingContext,
): Compiled {
  const def = DecodeOperand(stage, SECOND_OPERAND, context);
  const name = StageOperand(stage, FIRST_OPERAND);
  const nextAlias = () => context.nextAlias();
  if (IsString(name)) {
    return source.field(name, def, nextAlias);
  }
  const key = RequireOperand(
    DecodeValue(ClassifyMember(name), context),
    stage,
    FIRST_OPERAND,
  );
  return {
    ...source.dynamicField(KeyText(key, context), def, nextAlias),
    computed: true,
  };
}

/**
 * A computed key's text. The text read of a JSON value spells the value twice, to test its kind and
 * to take its text, so a key with no static path, or read through a computed key, is held once in
 * a one-row table: a chain of them then grows the statement linearly. A key read by a static path,
 * such as a row's member, is read in place, which keeps the common one-level read as it was.
 */
function KeyText(key: Compiled, context: DecodingContext): Compiled {
  if (!IsJsonBacked(key.type) || (key.path !== undefined && !key.computed)) {
    return key;
  }
  return HeldText(key, context);
}

/**
 * A value's text, with a value read through a computed key held once in a one-row table, as
 * {@link KeyText} holds it, so a text read of it does not spell the read twice.
 */
export function TextOf(value: Compiled, context: DecodingContext): Compiled {
  if (!IsJsonBacked(value.type) || !value.computed) {
    return Text(context.dialect, value);
  }
  return HeldText(value, context);
}

function HeldText(key: Compiled, context: DecodingContext): Compiled {
  const { dialect } = context;
  const alias = context.nextAlias();
  const held = dialect.sql.rows.hold(key.sql, alias);
  return {
    sql: sql`(SELECT ${dialect.sql.json.as(held.value, TEXT.kind)} FROM ${held.from} AS ${ident(alias)})`,
    type: TEXT,
  };
}
