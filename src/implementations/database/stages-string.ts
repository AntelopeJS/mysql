import type { ScalarSyntax } from "../../dialect/sql-types";
import { TextParam, Truth } from "./sql";
import { AsFloat } from "./readings";
import { ArrayOf, IsJsonBacked, TEXT } from "./types";
import { IsString } from "./guards";
import { OptionsOf } from "./utils";
import { StageOperand } from "./member";
import {
  BuildStages,
  DecodeOperand,
  FIRST_OPERAND,
  Lift,
  LiftRaw,
  RequireOperand,
  TextOf,
  type StageHandler,
  type StageMap,
} from "./stage";

interface SplitOptions {
  separator?: string;
  maxSplits?: number;
}

const DEFAULT_SEPARATOR = " ";

/** The most pieces a split is asked for, which no text reaches. */
const MAX_PIECES = 2147483647;

/** The member of the engine's scalar syntax that each stage applies. */
const CASE_FUNCTIONS = {
  str_upcase: "upper",
  str_downcase: "lower",
} satisfies Record<string, keyof ScalarSyntax>;

function CaseStage(convert: "upper" | "lower"): StageHandler {
  return Lift((value, _args, _stage, context) => ({
    sql: context.dialect.sql.scalar[convert](TextOf(value, context).sql),
    type: TEXT,
  }));
}

const LengthStage = Lift((value, _args, _stage, context) =>
  AsFloat(
    context.dialect,
    context.dialect.sql.scalar.characters(TextOf(value, context).sql),
  ),
);

const ConcatStage = Lift((value, args, stage, context) => {
  const dialect = context.dialect;
  const other = RequireOperand(args[FIRST_OPERAND], stage, FIRST_OPERAND);
  return {
    sql: dialect.sql.scalar.concat([
      TextOf(value, context).sql,
      TextOf(other, context).sql,
    ]),
    type: TEXT,
  };
});

const MatchStage = LiftRaw((value, stage, context) => {
  const dialect = context.dialect;
  if (
    value.type.kind !== TEXT.kind &&
    !IsJsonBacked(value.type) &&
    !dialect.sql.scalar.regex.matchesRendering
  ) {
    return Truth(dialect, dialect.sql.scalar.logic.never);
  }
  const { logic, regex } = dialect.sql.scalar;
  const raw = StageOperand(stage, FIRST_OPERAND);
  if (IsString(raw) && regex.matchesLiteral) {
    const test = regex.matchesLiteral(TextOf(value, context).sql, raw);
    return Truth(dialect, logic.certain(test));
  }
  const pattern = IsString(raw)
    ? TextParam(dialect, regex.translate(raw))
    : RequireOperand(
        DecodeOperand(stage, FIRST_OPERAND, context),
        stage,
        FIRST_OPERAND,
      );
  return Truth(
    dialect,
    logic.certain(
      regex.matches(TextOf(value, context).sql, TextOf(pattern, context).sql),
    ),
  );
});

/** `NaN` names no bound at all, and `Infinity` is every piece. */
function PieceLimit(maxSplits: number | undefined): number | undefined {
  if (maxSplits === undefined || Number.isNaN(maxSplits)) {
    return undefined;
  }
  return Math.min(Math.max(Math.trunc(maxSplits), 0), MAX_PIECES);
}

const SplitStage = LiftRaw((value, stage, context) => {
  const dialect = context.dialect;
  const options: SplitOptions = OptionsOf(stage) ?? {};
  return {
    sql: dialect.sql.json.split(
      TextOf(value, context).sql,
      options.separator ?? DEFAULT_SEPARATOR,
      PieceLimit(options.maxSplits),
      context.nextAlias(),
    ),
    type: ArrayOf(TEXT),
  };
});

/**
 * String stages.
 *
 * Every operand is read through `TextOf`, which for a JSON source is the projection guarded on the
 * value being a JSON string, so a stored number yields NULL rather than its decimal spelling,
 * which keeps a heterogeneous overflow key from comparing equal across types. A timestamp is its
 * ISO 8601 rendering in UTC.
 *
 * - `str_len` counts codepoints, as the contract documents; JavaScript's `String.length` counts
 *   UTF-16 code units, so the two disagree on an astral-plane character.
 * - `str_concat` is `CONCAT`, whose NULL operand makes the whole result NULL. MySQL's `||` is OR
 *   and is never emitted.
 * - `str_match` answers a boolean, false wherever the value is absent, `null`, an array or an
 *   object. The dialect says whether a declared number, boolean or instant is matched by its text
 *   rendering or is false too; a JSON one is false on every engine. A literal
 *   pattern is rewritten from JavaScript's flavour into the engine's by the dialect; a pattern
 *   computed from a value is bound as it is.
 * - `str_split` carries its separator and its bound in `stage.options` and takes no arguments,
 *   which is why it is lifted raw. `maxSplits` truncates the result, and an empty text is one
 *   empty piece.
 */
export const STRING_STAGES: StageMap = {
  ...BuildStages(CASE_FUNCTIONS, CaseStage),
  str_len: LengthStage,
  str_concat: ConcatStage,
  str_match: MatchStage,
  str_split: SplitStage,
};
