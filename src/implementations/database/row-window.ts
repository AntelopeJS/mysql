import type { QueryStage } from "@antelopejs/interface-database/common";

import { ClassifyMember, StageOperand } from "./member";
import { FIRST_OPERAND, SECOND_OPERAND } from "./stage";

/** The row count that makes a relation answer at most one row, which `nth` and a lookup take. */
export const SINGLE_ROW = 1;

/** The rows a relation answers, from the first it reads past `offset`, `limit` of them where set. */
export interface RowWindow {
  readonly offset: number;
  readonly limit?: number;
}

/** The rows a run of stages reads of the relation ahead of it. */
export interface RowsRead extends RowWindow {
  /**
   * Whether the query computes its answer from each of them: no stage past the run chooses among
   * them, or a `group` folds them all.
   */
  readonly answered: boolean;
}

/** A row count the caller wrote as a number: none where it is infinite. */
export function ConstantCount(value: number): number | undefined {
  return Number.isFinite(value)
    ? Math.min(Math.max(Math.trunc(value), 0), Number.MAX_SAFE_INTEGER)
    : undefined;
}

/** The rows of `window` that a bound of `offset` and `limit` keeps. */
function Within(window: RowWindow, offset: number, limit?: number): RowWindow {
  const left =
    window.limit === undefined ? undefined : Math.max(0, window.limit - offset);
  const kept = [left, limit].filter((count) => count !== undefined);
  return {
    offset: Math.min(window.offset + offset, Number.MAX_SAFE_INTEGER),
    limit: kept.length > 0 ? Math.min(...kept) : undefined,
  };
}

/** A later stage's row bound written as a number, `null` where the statement computes it. */
function LaterBound(
  stage: QueryStage,
  index: number,
): number | undefined | null {
  if (stage.args[index] === undefined) {
    return undefined;
  }
  const member = ClassifyMember(StageOperand(stage, index));
  return member.kind === "number" ? ConstantCount(member.value) : null;
}

/** The stages that answer one row per row and read no other, so a bound after them bounds a map before. */
const ROW_KEEPING: ReadonlySet<string> = new Set([
  "key",
  "default",
  "map",
  "pluck",
  "without",
  "lookup",
]);

/** The stages that read every row before they answer the first. */
const READS_ALL: ReadonlySet<string> = new Set(["orderBy", "group"]);

/**
 * How many of the `stages` compute a value of each row ahead of a `slice` or an `nth` that may answer
 * before every row is read. None where the query reads every row.
 */
export function ComputedBeforeStop(
  stages: readonly QueryStage[],
): number | undefined {
  const stop = stages.findIndex(
    ({ stage }) => READS_ALL.has(stage) || stage === "slice" || stage === "nth",
  );
  return stop < 0 || READS_ALL.has(stages[stop].stage)
    ? undefined
    : stages.slice(0, stop).filter(({ stage }) => ROW_KEEPING.has(stage))
        .length;
}

/**
 * The rows of `start` that the stages `later` read: those within the bounds of each `slice` and
 * `nth` that only {@link ROW_KEEPING} stages come before. Any other stage reads every row it is
 * given, so a bound after it bounds none of them. None where a bound is one the statement computes.
 */
export function RowsReadBy(
  later: readonly QueryStage[],
  start: RowWindow = { offset: 0 },
): RowsRead | undefined {
  let window = start;
  for (const next of later) {
    if (ROW_KEEPING.has(next.stage)) {
      continue;
    }
    if (next.stage !== "slice" && next.stage !== "nth") {
      return { ...window, answered: next.stage === "group" };
    }
    const offset = LaterBound(next, FIRST_OPERAND);
    const limit =
      next.stage === "nth" ? SINGLE_ROW : LaterBound(next, SECOND_OPERAND);
    if (offset === null || limit === null) {
      return undefined;
    }
    window = Within(window, offset ?? 0, limit);
  }
  return { ...window, answered: true };
}
