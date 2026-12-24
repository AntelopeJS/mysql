import type { StagedObject } from "@antelopejs/interface-database/common";
import type { Query } from "@antelopejs/interface-database";

import { GetDialect } from "../connection";
import type { Sql } from "../statement";
import { DecodingContext } from "../implementations/database/context";
import { CompileExpression } from "../implementations/database/expression";
import { CompileSubquery } from "../implementations/database/subquery";
import {
  ApplyStages,
  CompileRelation,
} from "../implementations/database/pipeline";
import { BuildRoot } from "../implementations/database/selection";
import {
  CompileWrite,
  SplitWrite,
  WriteRead,
} from "../implementations/database/writes";
import {
  type WriteStatement,
  WriteTargetOf,
} from "../implementations/database/writes-shared";
import { Assert } from "../implementations/database/guards";
import { RenderStatement } from "../implementations/database/render";

function Context(): DecodingContext {
  return new DecodingContext(
    {
      expression: CompileExpression,
      subquery: CompileSubquery,
      relation: CompileRelation,
    },
    GetDialect(),
  );
}

/** A statement compiled as `RunQuery` compiles a read, against the live registry. */
export function Compiled(query: StagedObject): Sql {
  const context = Context();
  return RenderStatement(CompileRelation(query.build(), context), context);
}

/** What a write that answers a count compiles to, as `RunQuery` compiles it, against the live registry. */
export function CompiledWrite(
  query: Query<number>,
): Extract<WriteStatement, { kind: "count" }> {
  const context = Context();
  const stages = query.build();
  const root = BuildRoot(stages, context);
  const split = SplitWrite(root.rest);
  const relation = ApplyStages(
    WriteRead(root.relation, split),
    split.pipeline,
    context,
  );
  Assert(split.write, () => "The query writes nothing");
  const write = CompileWrite(
    WriteTargetOf(root, relation),
    split.write,
    context,
  );
  Assert(write.kind === "count", () => "The write answers no count");
  return write;
}
