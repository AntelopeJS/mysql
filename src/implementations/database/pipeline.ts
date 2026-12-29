import type { QueryStage } from "@antelopejs/interface-database/common";

import { SplitWrite } from "./writes";
import { BuildRoot } from "./selection";
import { type Relation, WrittenRow } from "./relation";
import { ROW_STAGES } from "./stages-rows";
import type { DecodingContext } from "./context";
import { AGGREGATE_STAGES } from "./stages-aggregate";
import { GROUP_STAGES } from "./stages-group";
import { JOIN_STAGES } from "./stages-join";
import { SELECTION_STAGES } from "./stages-selection";
import { PROJECTION_STAGES } from "./stages-projection";
import { RowsChosenFirst } from "./rows-first";
import { ComputedBeforeStop } from "./row-window";
import { KeyedForPages } from "./paging";
import { WRITE_ALIAS } from "./writes-shared";

/**
 * One step of the read pipeline: it either absorbs into the relation it is given or wraps it,
 * and every wrap decision goes through `Prepare`. `later` holds the stages that follow it.
 */
export type PipelineStage = (
  relation: Relation,
  stage: QueryStage,
  context: DecodingContext,
  later: readonly QueryStage[],
) => Relation;

export type PipelineStageMap = Record<string, PipelineStage>;

/**
 * The merged stage vocabulary, spread once at module scope. No family module imports this one at
 * runtime — a stage that needs a nested query asks the context — so no family can be half-written
 * when the spread runs. A family is added as a module and spread here.
 */
const PIPELINE_STAGES = {
  ...ROW_STAGES,
  ...SELECTION_STAGES,
  ...PROJECTION_STAGES,
  ...AGGREGATE_STAGES,
  ...GROUP_STAGES,
  ...JOIN_STAGES,
} satisfies PipelineStageMap;

/** The stage that opens a change feed, which only an iterated query's last stage may be. */
export const CHANGES_STAGE = "changes";

/**
 * Stages this backend refuses wherever they reach the fold. An iterated feed is dispatched before
 * any compilation, so a `changes` that arrives here is either not the last stage or is being
 * awaited, which asks for a finite answer to an unbounded question.
 */
const REJECTED_STAGES = new Map<string, string>([
  [
    CHANGES_STAGE,
    "A 'changes' feed must be the last stage of a query and must be iterated rather than awaited",
  ],
]);

function StageError(name: string): Error {
  const refusal = REJECTED_STAGES.get(name);
  if (refusal !== undefined) {
    return new Error(refusal);
  }
  return new Error(`Unsupported query stage '${name}'`);
}

/** Whether the read pipeline knows a stage by name. */
export function IsPipelineStage(name: string): boolean {
  return Object.hasOwn(PIPELINE_STAGES, name);
}

/** The stages that sort the rows or bound them, which test no row. */
const PLACING_STAGES: ReadonlySet<string> = new Set([
  "orderBy",
  "slice",
  "nth",
]);

/** The stages that test each row by itself. */
const TESTING_STAGES: ReadonlyMap<string, PipelineStage> = new Map(
  Object.entries({ filter: ROW_STAGES.filter, ...SELECTION_STAGES }),
);

/**
 * The {@link Relation.written} of `after`, which `stage` made of `before`. None while `after` reads
 * the written table itself, nor past a stage that does more than sort, bound or test the rows.
 */
function Written(
  before: Relation,
  after: Relation,
  stage: QueryStage,
  context: DecodingContext,
): Relation | undefined {
  if (after.alias === WRITE_ALIAS) {
    return undefined;
  }
  const row =
    before.written ??
    (before.alias === WRITE_ALIAS ? WrittenRow(before) : undefined);
  if (!row || PLACING_STAGES.has(stage.stage)) {
    return row;
  }
  return TESTING_STAGES.get(stage.stage)?.(row, stage, context, []);
}

function ApplyStage(
  relation: Relation,
  stage: QueryStage,
  context: DecodingContext,
  later: readonly QueryStage[],
): Relation {
  if (!Object.hasOwn(PIPELINE_STAGES, stage.stage)) {
    throw StageError(stage.stage);
  }
  const applied = PIPELINE_STAGES[stage.stage](relation, stage, context, later);
  applied.written = Written(relation, applied, stage, context);
  return applied;
}

/** Folds the pipeline stages that follow a query's root prefix into one relation. */
export function ApplyStages(
  relation: Relation,
  stages: QueryStage[],
  context: DecodingContext,
): Relation {
  let current = KeyedForPages(relation, stages);
  let rest: readonly QueryStage[] = stages;
  while (rest.length > 0) {
    const from = current;
    const remaining = rest;
    const ahead = context.attempt(() =>
      RowsChosenFirst(from, remaining, context),
    );
    const stages = ahead?.stages ?? rest;
    const [stage, ...later] = stages;
    current = {
      ...(ahead?.relation ?? current),
      computedBeforeStop: ComputedBeforeStop(stages),
    };
    current = ApplyStage(current, stage, context, later);
    rest = later;
  }
  return current;
}

/** Refuses a nested query that ends in a write, naming the stage rather than the value. */
function RefuseNestedWrite(write: QueryStage): never {
  throw new Error(
    `The '${write.stage}' stage writes, so it cannot be nested inside another query`,
  );
}

/**
 * Compiles a whole query nested inside another one, root prefix and all: the one door a union's
 * other side and a correlated subquery take, wired onto the context so no stage family imports
 * this module. `RunQuery` does not use it, because it splits a terminal write off between the root
 * and the fold and needs the root's instance for the write.
 */
export function CompileRelation(
  stages: QueryStage[],
  context: DecodingContext,
): Relation {
  const root = BuildRoot(stages, context);
  const split = SplitWrite(root.rest);
  if (split.write) {
    RefuseNestedWrite(split.write);
  }
  return ApplyStages(root.relation, split.pipeline, context);
}
