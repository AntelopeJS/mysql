import type { QueryStage } from "@antelopejs/interface-database/common";

import { InsertWrite } from "./writes-insert";
import type { DecodingContext } from "./context";
import { ATOMIC_MUTATION, AtomicWrite } from "./writes-atomic";
import { DeleteWrite, ReplaceWrite, UpdateWrite } from "./writes-identity";
import {
  WRITE_ALIAS,
  type WriteCompiler,
  type WriteStatement,
  type WriteTarget,
} from "./writes-shared";
import { BuildRoot, type RootSelection } from "./selection";
import { type Relation, RequireOrigin } from "./relation";
import { Assert } from "./guards";

/**
 * One terminal stage, and whether it reads the rows it is applied to: a write that ignores the
 * relation may not follow a stage that shaped one. Stated beside the compiler, so a new write is
 * registered in one place.
 */
interface WriteSpec {
  compile: WriteCompiler;
  readsRelation: boolean;
}

/** A query's pipeline stages, and the terminal write that follows them if there is one. */
interface WriteSplit {
  pipeline: QueryStage[];
  write?: QueryStage;
}

/**
 * The table read a query's stages fold from. Where the engine's writes need it, an owned table's
 * write locks each row exclusively as its read reaches it, in the block that reads the table
 * however deep a stage nests that block.
 */
function WriteRead(table: Relation, split: WriteSplit): Relation {
  const owned = !RequireOrigin(table).model.external;
  return split.write !== undefined &&
    owned &&
    table.dialect.sql.writes.locksRead
    ? { ...table, locked: true }
    : table;
}

/** The terminal stages, each compiling a statement that is not a `SELECT`. */
const WRITE_STAGES = new Map<string, WriteSpec>([
  [ATOMIC_MUTATION, { compile: AtomicWrite, readsRelation: false }],
  ["insert", { compile: InsertWrite, readsRelation: false }],
  ["update", { compile: UpdateWrite, readsRelation: true }],
  ["replace", { compile: ReplaceWrite, readsRelation: true }],
  ["delete", { compile: DeleteWrite, readsRelation: true }],
]);

function RefuseWrites(stages: QueryStage[]): void {
  for (const stage of stages) {
    Assert(
      !WRITE_STAGES.has(stage.stage),
      () =>
        `The '${stage.stage}' stage writes and can only be the last stage of a query`,
    );
  }
}

/** Refuses a write that would silently drop the pipeline it follows, naming every discarded stage. */
function RefuseDiscardedStages(
  write: QueryStage,
  spec: WriteSpec,
  pipeline: QueryStage[],
): void {
  if (spec.readsRelation || pipeline.length === 0) {
    return;
  }
  const discarded = pipeline.map((stage) => `'${stage.stage}'`).join(", ");
  throw new Error(
    `The '${write.stage}' stage does not read the rows it is applied to, so every stage before it would be discarded: ${discarded}`,
  );
}

/**
 * Separates a query's terminal write from the pipeline that precedes it. A write produces a
 * statement rather than a relation, so the fold never sees it, and a write anywhere but last is an
 * error naming it.
 */
export function SplitWrite(stages: QueryStage[]): WriteSplit {
  const last = stages.at(-1);
  const spec = last ? WRITE_STAGES.get(last.stage) : undefined;
  if (!last || !spec) {
    RefuseWrites(stages);
    return { pipeline: stages };
  }
  const pipeline = stages.slice(0, -1);
  RefuseWrites(pipeline);
  RefuseDiscardedStages(last, spec, pipeline);
  return { pipeline, write: last };
}

/** Whether a query writes, on an engine that reads the table at the alias of the written one. */
function ReadsWritten(stages: QueryStage[], context: DecodingContext): boolean {
  const last = stages.at(-1);
  return (
    context.dialect.sql.writes.checksWritten &&
    last !== undefined &&
    WRITE_STAGES.has(last.stage)
  );
}

/** The root of a query, and what follows it with the terminal write split off. */
export interface SplitQuery {
  /** Its relation is the one the pipeline folds from, read as the write needs it. */
  root: RootSelection;
  split: WriteSplit;
}

/** Splits a query into the table it reads or writes, its pipeline and its terminal write. */
export function SplitRoot(
  stages: QueryStage[],
  context: DecodingContext,
): SplitQuery {
  const root = ReadsWritten(stages, context)
    ? BuildRoot(stages, context, WRITE_ALIAS)
    : BuildRoot(stages, context);
  const split = SplitWrite(root.rest);
  return {
    root: { ...root, relation: WriteRead(root.relation, split) },
    split,
  };
}

export function CompileWrite(
  target: WriteTarget,
  stage: QueryStage,
  context: DecodingContext,
): WriteStatement {
  const spec = WRITE_STAGES.get(stage.stage);
  Assert(spec, () => `Unsupported write stage '${stage.stage}'`);
  return spec.compile(target, stage, context);
}
