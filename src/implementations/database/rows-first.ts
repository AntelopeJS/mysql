import type { QueryStage } from "@antelopejs/interface-database/common";

import { Identity } from "../../statement";
import type { DecodingContext } from "./context";
import { SortTerms } from "./json";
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
  RequireOrigin,
  SortedTerms,
} from "./relation";
import { HasFlag, WHERE_BLOCKERS } from "./relation-flags";
import { IsBounded, NestedInOrder, TieKeyOf } from "./render";
import { PATH_SEPARATOR, type RowSource } from "./row-source";
import { type Compiled, QualifiedColumn } from "./sql";
import { ORDER_BLOCKERS, ROW_STAGES, SortOf } from "./stages-rows";
import { IsJsonBacked } from "./types";
import { EXTRA_COLUMN, ID_COLUMN, INSTANCE_COLUMN } from "./utils";
import { Prepare } from "./wrap";

/**
 * A member of the document that stages make of a table's row, as that document answers it, or nothing
 * where only the document does: a member a stage computes, or one stored as JSON. A JSON column does
 * not tell an absent value from a null left in the overflow document, and a repeated key of either
 * reads apart once they are merged. An undeclared field is a member of the overflow document alone,
 * and stays the same member of the row's document where no key can repeat.
 */
function KeptField(
  relation: Relation,
  member: string,
  kept: KeptMembers,
): Compiled | undefined {
  const { fields } = RequireOrigin(relation).model;
  const { aheadOfLookup } = relation.dialect.sql.rows;
  const name = kept.fieldOf(member);
  if (!aheadOfLookup || name === undefined || name === INSTANCE_COLUMN) {
    return undefined;
  }
  const value = relation.source.field(name);
  if (name !== ID_COLUMN && !Object.hasOwn(fields, name)) {
    return aheadOfLookup.keysOnce && kept.ofRow ? value : undefined;
  }
  if (IsJsonBacked(value.type)) {
    return undefined;
  }
  if (name === ID_COLUMN) {
    return value;
  }
  const extra = QualifiedColumn(relation.alias, EXTRA_COLUMN);
  const left = kept.byField
    ? undefined
    : relation.dialect.sql.json.member(extra, name);
  const { merged } = kept;
  const sql = aheadOfLookup.documented(value.sql, value.type.kind, {
    left,
    merged,
  });
  return sql === value.sql ? value : { sql, type: value.type };
}

/** Ends the compilation of a filter that reads what only the document answers. */
class ReadsDocument extends Error {}

/** A table's row where it reads as the document made of it, and {@link ReadsDocument} elsewhere. */
class KeptFields implements RowSource {
  public constructor(
    private readonly relation: Relation,
    private readonly kept: KeptMembers,
  ) {}

  public field(name: string, def?: Compiled): Compiled {
    const kept = def ? undefined : KeptField(this.relation, name, this.kept);
    if (!kept) {
      throw new ReadsDocument();
    }
    return kept;
  }

  public dynamicField(): never {
    throw new ReadsDocument();
  }

  public toJson(): never {
    throw new ReadsDocument();
  }

  public keyTypes(): never {
    throw new ReadsDocument();
  }
}

/** Applies a stage to the rows before the documents are made, or nothing where it reads what only they answer. */
type StageAhead = (
  relation: Relation,
  stage: QueryStage,
  context: DecodingContext,
  kept: KeptMembers,
) => Relation | undefined;

const FilterAhead: StageAhead = (relation, stage, context, kept) => {
  const prepared = Prepare(relation, WHERE_BLOCKERS, context);
  const source = new KeptFields(prepared, kept);
  const where = [...prepared.where];
  try {
    const rows = { ...prepared, where, source };
    const filtered = ROW_STAGES.filter(rows, stage, context, []);
    const readsId = kept.fieldOf(ID_COLUMN) === ID_COLUMN;
    const idBound = readsId ? filtered.idBound : prepared.idBound;
    return { ...filtered, idBound, source: prepared.source };
  } catch (error) {
    if (error instanceof ReadsDocument) {
      return undefined;
    }
    throw error;
  }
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

/** Whether the stages that follow are given the rows of a table, and are read once for each. */
function ReadsTableRows(
  relation: Relation,
  { depth }: DecodingContext,
): boolean {
  return (
    relation.dialect.sql.rows.aheadOfLookup !== undefined &&
    depth === 0 &&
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
  if (count === 0 || !isChosen || !ReadsTableRows(relation, context)) {
    return undefined;
  }
  const made = stages.slice(0, count);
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
