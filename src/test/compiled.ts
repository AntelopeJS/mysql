import { expect } from "chai";
import type { StagedObject } from "@antelopejs/interface-database/common";
import type { Query } from "@antelopejs/interface-database";

import { GetDialect } from "../connection";
import { Bind, type Sql } from "../statement";
import { DecodingContext } from "../implementations/database/context";
import { CompileExpression } from "../implementations/database/expression";
import { CompileSubquery } from "../implementations/database/subquery";
import {
  ApplyStages,
  CompileRelation,
} from "../implementations/database/pipeline";
import { CompileWrite, SplitRoot } from "../implementations/database/writes";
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

const NULL_IF = "NULLIF";

/** How many `NULLIF`s of a text stand one inside another where they nest deepest. */
function NestedNullIfs(text: string): number {
  const open: number[] = [0];
  let deepest = 0;
  for (const [token] of text.matchAll(/(?:NULLIF)?\(|\)/g)) {
    if (token === ")") {
      open.pop();
      continue;
    }
    const depth = open[open.length - 1] + Number(token.startsWith(NULL_IF));
    deepest = Math.max(deepest, depth);
    open.push(depth);
  }
  return deepest;
}

/**
 * Holds the statement of a chain of `links` reads to one read of each link's value. A link spelled
 * twice doubles the text with each link. A link inside two `NULLIF`s nested in one another is spelled
 * once and read more than once, since MySQL, MariaDB and SQL Server read a `NULLIF` operand twice.
 */
export function ExpectEachLinkReadOnce(
  chain: (links: number) => StagedObject,
  links: number,
): void {
  const text = (count: number) =>
    Bind(Compiled(chain(count)), GetDialect().spelling).sql;
  const whole = text(links);
  expect(NestedNullIfs(whole)).to.be.at.most(1);
  expect(whole.length).to.be.below(3 * text(Math.floor(links / 2)).length);
}

/** What a write that answers a count compiles to, as `RunQuery` compiles it, against the live registry. */
export function CompiledWrite(
  query: Query<number>,
): Extract<WriteStatement, { kind: "count" }> {
  const context = Context();
  const { root, split } = SplitRoot(query.build(), context);
  const relation = ApplyStages(root.relation, split.pipeline, context);
  Assert(split.write, () => "The query writes nothing");
  const write = CompileWrite(
    WriteTargetOf(root, relation),
    split.write,
    context,
  );
  Assert(write.kind === "count", () => "The write answers no count");
  return write;
}

/** A JSON object nested to an arbitrary depth under string keys. */
export interface Nested {
  [key: string]: Nested | string | null;
}

/** A `Nested` object `depth` levels deep under `"k"`, holding `leaf` at the bottom. */
export function NestOf(depth: number, leaf: string | null): Nested {
  return { k: depth === 1 ? leaf : NestOf(depth - 1, leaf) };
}
