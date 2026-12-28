import type { QueryStage } from "@antelopejs/interface-database/common";

import type { Dialect } from "../../dialect";
import {
  ReadsTable,
  Settled,
  type Sql,
  ident,
  join,
  sql,
} from "../../statement";
import { SplitWrite } from "./writes";
import { AsJson } from "./readings";
import { DecodingContext } from "./context";
import { CompileSubquery } from "./subquery";
import { QualifiedColumn, Truth } from "./sql";
import { CompileExpression } from "./expression";
import { CellDecoder, type Decode } from "./result";
import { BOOL, JsonOf, OPAQUE } from "./types";
import { ApplyStages, CompileRelation, IsPipelineStage } from "./pipeline";
import {
  CurrentValue,
  LoggedRelation,
  type Relation,
  type TableOrigin,
} from "./relation";
import { Render } from "./render";
import { NEW_IMAGE_COLUMN, OLD_IMAGE_COLUMN } from "./utils";

/** The alias the poll reads a log row at, which both sides read its images through. */
export const EVENT_ALIAS = "ev";

/**
 * The alias each side's one row is read through, fixed rather than taken from the context.
 * Each side renders into its own subselect, so the name cannot collide outside it.
 */
const SIDE_ALIAS = "s";

const DOC_KEY = "doc";
const MATCHED_KEY = "matched";

/** Whether a stage decides which rows pass, or what a passing row delivers. */
type FeedStageRole = "selects" | "projects";

/**
 * The stages a feed accepts before `changes()`, chosen by meaning rather than by what compiles.
 * `get` is the predicate alone here, and a `lookup` resolves as of delivery, not as of the event.
 */
const FEED_STAGES: ReadonlyMap<string, FeedStageRole> = new Map([
  ["filter", "selects"],
  ["map", "projects"],
  ["pluck", "projects"],
  ["without", "projects"],
  ["key", "projects"],
  ["default", "projects"],
  ["get", "selects"],
  ["getAll", "selects"],
  ["between", "selects"],
  ["lookup", "projects"],
]);

/**
 * What the stages compile to: one JSON column per side of an event, `{doc, matched}`, which holds what
 * the side projects and whether it passed the stages' predicates. Each poll repeats both, so they are
 * settled.
 */
export interface FeedPlan {
  readonly old: Sql;
  readonly new: Sql;
  /** Decodes a side, with the instants its document declares revived. */
  readonly decode: Decode;
  /** Whether a side reads a table, as a `lookup` does, so what a poll costs depends on the feed. */
  readonly readsTable: boolean;
}

const EVENT = ident(EVENT_ALIAS);

/** One side's value, read only where the log row holds that image: an insert has no old row. */
function WhereLogged(image: string, statement: Sql): Sql {
  return sql`CASE WHEN ${EVENT}.${ident(image)} IS NOT NULL THEN (${statement}) END`;
}

function IsKnownStage(stage: QueryStage): boolean {
  return (
    IsPipelineStage(stage.stage) || SplitWrite([stage]).write !== undefined
  );
}

/**
 * Refuses a stage a feed cannot answer, naming the position as well as the stage.
 * Every stage refused here is legal one level out, so naming only the stage would mislead.
 */
function RefuseStage(stage: QueryStage): never {
  if (IsKnownStage(stage)) {
    throw new Error(
      `The '${stage.stage}' stage cannot be used before 'changes': it needs a total order or a finite relation, and a change feed is neither`,
    );
  }
  throw new Error(`Unsupported query stage '${stage.stage}'`);
}

function Accepted(stages: QueryStage[]): QueryStage[] {
  for (const stage of stages) {
    if (!FEED_STAGES.has(stage.stage)) {
      RefuseStage(stage);
    }
  }
  return stages;
}

/** One side's predicates as a SQL boolean: every one the stages absorbed, or nothing to test. */
function Matches({ dialect, where }: Relation): Sql {
  return where.length > 0
    ? join(where, sql` AND `)
    : dialect.sql.scalar.logic.always;
}

/** A side's match test as a value, false where the side has no row. */
function MatchedOrNot(dialect: Dialect, matched: Sql): Sql {
  const { logic } = dialect.sql.scalar;
  return sql`COALESCE(${matched}, ${logic.truth(logic.never)})`;
}

/**
 * One side's select list: the document `projected` delivers beside whether `matched` passed, as
 * the text of one JSON object, so a document nested to the engine's depth limit is still delivered.
 * `matched` is its own statement, since a stage that wraps the filtered side keeps its predicates
 * inside the wrap and answers no row, rather than a false one, for a side that fails them. Without
 * it, every side passes.
 */
function Side(projected: Relation, matched: Sql | undefined): Relation {
  const { json, scalar } = projected.dialect.sql;
  const document = AsJson(projected.dialect, CurrentValue(projected));
  const test = matched
    ? MatchedOrNot(projected.dialect, sql`(${matched})`)
    : scalar.logic.truth(scalar.logic.always);
  const passed = json.of(test, "bool");
  return {
    ...projected,
    projection: {
      sql: json.objectText([
        [DOC_KEY, document.sql],
        [MATCHED_KEY, passed],
      ]),
      type: OPAQUE,
    },
  };
}

/** Whether the side passed the stages' predicates, as a SQL boolean over its one row or none. */
function Match(folded: Relation): Relation {
  return {
    ...folded,
    where: [],
    projection: Truth(folded.dialect, Matches(folded)),
  };
}

/** The stages of one role: those that select, or those that build what a side delivers, which no predicate changes. */
function InRole(stages: QueryStage[], role: FeedStageRole): QueryStage[] {
  return stages.filter((stage) => FEED_STAGES.get(stage.stage) === role);
}

/**
 * Compiles the stages against one side's row, with the `from` real from the start.
 * A stage that wraps renders its input into its own `from`, where no later substitution reaches.
 */
function CompileSide(
  stages: QueryStage[],
  origin: TableOrigin,
  context: DecodingContext,
  image: string,
): Relation {
  const { from, value } = context.dialect.sql.rows.hold(
    QualifiedColumn(EVENT_ALIAS, image),
    SIDE_ALIAS,
  );
  const relation = LoggedRelation(
    context.dialect,
    from,
    SIDE_ALIAS,
    value,
    origin,
  );
  return ApplyStages(relation, stages, context);
}

/**
 * Compiles the stages against each side of a logged event.
 *
 * **The relation-per-side is the mechanism rather than an economy.** Sourcing the stages directly
 * off the log's two columns looks simpler and breaks immediately: `filter` absorbs into the
 * relation's `WHERE`, and deciding "matched before **or** matches now" needs that predicate as a
 * boolean value. So each side is an ordinary relation over one row, folded by the ordinary fold.
 *
 * The predicate is evaluated **independently on both sides** and the caller admits the event if
 * either matched. Testing one document instead, the new one where there is one, silently drops
 * every event where a row *leaves* the filter, because an update always has a new row to prefer.
 *
 * The documents follow the **operation**, not the membership: an update carries both sides even
 * where one of them no longer matches, which is what lets a consumer see what a row looked like
 * before it left the filter. So each document is compiled from the projecting stages alone, over
 * a relation that keeps its one row whatever a later stage wraps.
 *
 * A side is answered only for an event either side of which passed the stages: an engine builds a
 * side's document whenever it is read, and one that refuses a document nested too deep would fail the
 * poll over an event the feed never delivers. Where no stage selects, every event is delivered and
 * the poll holds no test, since the engine parses and plans the statement again for each poll.
 */
export function CompileFeed(
  stages: QueryStage[],
  origin: TableOrigin,
  dialect: Dialect,
): FeedPlan {
  const context = new DecodingContext(
    {
      expression: CompileExpression,
      subquery: CompileSubquery,
      relation: CompileRelation,
    },
    dialect,
  );
  const accepted = Accepted(stages);
  const projecting = InRole(accepted, "projects");
  const selects = InRole(accepted, "selects").length > 0;
  const [before, after] = [OLD_IMAGE_COLUMN, NEW_IMAGE_COLUMN].map((image) => {
    const matched = selects
      ? Render(Match(CompileSide(accepted, origin, context, image)))
      : undefined;
    const projected = CompileSide(projecting, origin, context, image);
    return { matched, projected };
  });
  const passes = (image: string, matched: Sql) =>
    dialect.sql.scalar.logic.holds(
      MatchedOrNot(dialect, WhereLogged(image, matched)),
    );
  const admitted =
    before.matched &&
    after.matched &&
    sql`(${passes(OLD_IMAGE_COLUMN, before.matched)} OR ${passes(NEW_IMAGE_COLUMN, after.matched)})`;
  const shown = (image: string, { projected, matched }: typeof before) => {
    const side = WhereLogged(image, Render(Side(projected, matched)));
    return admitted ? sql`CASE WHEN ${admitted} THEN ${side} END` : side;
  };
  const sides = {
    old: shown(OLD_IMAGE_COLUMN, before),
    new: shown(NEW_IMAGE_COLUMN, after),
  };
  return {
    old: Settled(sides.old, dialect.spelling),
    new: Settled(sides.new, dialect.spelling),
    readsTable: ReadsTable(sides.old) || ReadsTable(sides.new),
    decode: CellDecoder(
      JsonOf({
        [DOC_KEY]: CurrentValue(before.projected).type,
        [MATCHED_KEY]: BOOL,
      }),
    ),
  };
}
