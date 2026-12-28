import type { QueryStage } from "@antelopejs/interface-database/common";

import { Identity } from "../../statement";
import type { DecodingContext } from "./context";
import { SortTerms } from "./json";
import { KeptField, ReadingKept } from "./kept-fields";
import {
  KeptThrough,
  type KeptMembers,
  LeadingRowStages,
} from "./kept-members";
import { TieBreak } from "./paging";
import {
  IndexColumns,
  type OrderTerm,
  type Relation,
  SortedTerms,
} from "./relation";
import { HasFlag, WHERE_BLOCKERS } from "./relation-flags";
import { IsBounded, NestedInOrder, TieKeyOf } from "./render";
import { PATH_SEPARATOR } from "./row-source";
import type { Compiled } from "./sql";
import { ORDER_BLOCKERS, ROW_STAGES, SortOf } from "./stages-rows";
import { IsJsonBacked } from "./types";
import { ID_COLUMN } from "./utils";
import { Prepare } from "./wrap";

/** Applies a stage to the rows before the documents are made, or nothing where it reads what only they answer. */
type StageAhead = (
  relation: Relation,
  stage: QueryStage,
  context: DecodingContext,
  kept: KeptMembers,
) => Relation | undefined;

const FilterAhead: StageAhead = (relation, stage, context, kept) => {
  const prepared = Prepare(relation, WHERE_BLOCKERS, context);
  const where = [...prepared.where];
  const filtered = ReadingKept(prepared, kept, (source) =>
    ROW_STAGES.filter({ ...prepared, where, source }, stage, context, []),
  );
  const readsId = kept.fieldOf(ID_COLUMN) === ID_COLUMN;
  return (
    filtered && {
      ...filtered,
      idBound: readsId ? filtered.idBound : prepared.idBound,
      source: prepared.source,
    }
  );
};

/** Whether a sort reads the name of an undeclared field as a path below its first segment. */
function ReadsBelow({ type }: Compiled, name: string): boolean {
  return IsJsonBacked(type) && name.includes(PATH_SEPARATOR);
}

/**
 * Sorts by the column, or by its index where that sorts by the whole column. The ties are settled as
 * those of the documents are.
 */
const SortAhead: StageAhead = (relation, stage, context, kept) => {
  const { name: member, descending } = SortOf(stage);
  const prepared = Prepare(relation, ORDER_BLOCKERS, context);
  const name = kept.fieldOf(member);
  const value = KeptField(prepared, member, kept);
  if (name === undefined || !value || ReadsBelow(value, name)) {
    return undefined;
  }
  const { dialect, orderBy, rowKey } = prepared;
  const members = IndexColumns(prepared, name);
  const terms = SortedTerms(members, name, descending);
  const isWhole =
    terms.length === 1 && Identity(terms[0].sql) === Identity(value.sql);
  const sorted: OrderTerm[] = isWhole
    ? terms
    : SortTerms(dialect, value).map((sql) => ({ sql, descending }));
  const tied = { ...prepared, rowKey: rowKey && TieKeyOf(dialect, rowKey) };
  return {
    ...prepared,
    orderBy: [...sorted, ...orderBy, ...TieBreak(tied, sorted)],
  };
};

/** The rows to make documents of, with a sorted page as a derived table where the engine would make those of the rows it leaves out. */
function PageApart(relation: Relation, context: DecodingContext): Relation {
  const { dialect, orderBy } = relation;
  const isPage = orderBy.length > 0 && IsBounded(relation);
  if (!isPage || !dialect.sql.rows.aheadOfLookup?.pagesApart) {
    return relation;
  }
  const page = NestedInOrder(relation, context);
  const { rowKey } = page;
  return { ...page, rowKey: rowKey && TieKeyOf(dialect, rowKey) };
}

const BoundAhead: StageAhead = (relation, stage, context) =>
  ROW_STAGES[stage.stage](relation, stage, context, []);

const STAGES_AHEAD: ReadonlyMap<string, StageAhead> = new Map([
  ["filter", FilterAhead],
  ["orderBy", SortAhead],
  ["slice", BoundAhead],
  ["nth", BoundAhead],
]);

/** A relation, and the stages still to apply to it. */
interface Folding {
  readonly relation: Relation;
  readonly stages: readonly QueryStage[];
}

/** Whether the stages `made` are given the rows of a table and are read once for each, as lookups are outside a nested query. */
function ReadsTableRows(
  relation: Relation,
  made: readonly QueryStage[],
  { depth }: DecodingContext,
): boolean {
  return (
    relation.dialect.sql.rows.aheadOfLookup !== undefined &&
    (depth === 0 || made.every(({ stage }) => stage !== "lookup")) &&
    relation.table !== undefined &&
    !HasFlag(relation, ["projection", "distinct", "aggregated"])
  );
}

/**
 * Applies the filters, and the sorts a bound follows, that come after projections and lookups and read
 * nothing those compute, so that a document is made of the rows they leave alone: a projection and a
 * lookup answer one row for each they are given, in their order. A sort no bound or filter follows
 * stays, since it leaves every row. Nothing where no stage can go first.
 */
export function RowsChosenFirst(
  relation: Relation,
  stages: readonly QueryStage[],
  context: DecodingContext,
): Folding | undefined {
  const count = LeadingRowStages(stages);
  const isChosen = STAGES_AHEAD.has(stages[count]?.stage);
  const made = stages.slice(0, count);
  if (count === 0 || !isChosen || !ReadsTableRows(relation, made, context)) {
    return undefined;
  }
  const kept = KeptThrough(made);
  if (!kept) {
    return undefined;
  }
  let ahead: Folding | undefined;
  let current: Relation | undefined = relation;
  let choosesRows = false;
  for (const [index, stage] of stages.slice(count).entries()) {
    const apply = STAGES_AHEAD.get(stage.stage);
    const from: Relation = { ...current };
    current = context.attempt(() => apply?.(from, stage, context, kept));
    if (!current) {
      break;
    }
    choosesRows ||= stage.stage === "filter" || stage.stage === "orderBy";
    if (choosesRows && stage.stage !== "orderBy") {
      ahead = {
        relation: current,
        stages: [...made, ...stages.slice(count + index + 1)],
      };
    }
  }
  return ahead && { ...ahead, relation: PageApart(ahead.relation, context) };
}
