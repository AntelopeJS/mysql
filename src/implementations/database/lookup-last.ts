import type { QueryStage } from "@antelopejs/interface-database/common";

import { Identity } from "../../statement";
import type { DecodingContext } from "./context";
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
import type { RowSource } from "./row-source";
import { type Compiled, QualifiedColumn } from "./sql";
import { LookupKeysOf } from "./stages-join";
import { ORDER_BLOCKERS, ROW_STAGES, SortOf } from "./stages-rows";
import { IsJsonBacked } from "./types";
import { EXTRA_COLUMN, ID_COLUMN } from "./utils";
import { Prepare } from "./wrap";

/** The names each lookup of a run replaces in the rows it is given. */
type ReplacedNames = ReadonlySet<string>;

/**
 * A field of a table's row as the document lookups make of the row answers it, or nothing for one
 * that only the document answers: a key a lookup replaces, or one stored as JSON. A JSON column does
 * not tell an absent value from a null left in the overflow document, and a repeated key of either
 * reads apart once they are merged.
 */
function KeptField(
  relation: Relation,
  name: string,
  replaced: ReplacedNames,
): Compiled | undefined {
  const { fields } = RequireOrigin(relation).model;
  const { aheadOfLookup } = relation.dialect.sql.rows;
  const isColumn = name === ID_COLUMN || Object.hasOwn(fields, name);
  if (!aheadOfLookup || !isColumn || replaced.has(name)) {
    return undefined;
  }
  const value = relation.source.field(name);
  if (IsJsonBacked(value.type)) {
    return undefined;
  }
  if (name === ID_COLUMN) {
    return value;
  }
  const extra = QualifiedColumn(relation.alias, EXTRA_COLUMN);
  const left = relation.dialect.sql.json.member(extra, name);
  const sql = aheadOfLookup.documented(value.sql, value.type.kind, left);
  return sql === value.sql ? value : { sql, type: value.type };
}

/** Ends the compilation of a filter that reads what a lookup answers. */
class ReadsLookedUp extends Error {}

/** A table's row where it reads as the document lookups make of it, and {@link ReadsLookedUp} elsewhere. */
class KeptFields implements RowSource {
  public constructor(
    private readonly relation: Relation,
    private readonly replaced: ReplacedNames,
  ) {}

  public field(name: string, def?: Compiled): Compiled {
    const kept = def
      ? undefined
      : KeptField(this.relation, name, this.replaced);
    if (!kept) {
      throw new ReadsLookedUp();
    }
    return kept;
  }

  public dynamicField(): never {
    throw new ReadsLookedUp();
  }

  public toJson(): never {
    throw new ReadsLookedUp();
  }

  public keyTypes(): never {
    throw new ReadsLookedUp();
  }
}

/** Applies a stage to the rows ahead of the lookups, or nothing where it reads what they answer. */
type StageAhead = (
  relation: Relation,
  stage: QueryStage,
  context: DecodingContext,
  replaced: ReplacedNames,
) => Relation | undefined;

const FilterAhead: StageAhead = (relation, stage, context, replaced) => {
  const prepared = Prepare(relation, WHERE_BLOCKERS, context);
  const source = new KeptFields(prepared, replaced);
  const where = [...prepared.where];
  try {
    const kept = { ...prepared, where, source };
    const filtered = ROW_STAGES.filter(kept, stage, context, []);
    return { ...filtered, source: prepared.source };
  } catch (error) {
    if (error instanceof ReadsLookedUp) {
      return undefined;
    }
    throw error;
  }
};

/**
 * Sorts by the column, or by its index where that sorts by the whole column. The ties are settled as
 * those of the looked-up documents are.
 */
const SortAhead: StageAhead = (relation, stage, context, replaced) => {
  const { name, descending } = SortOf(stage);
  const prepared = Prepare(relation, ORDER_BLOCKERS, context);
  const value = KeptField(prepared, name, replaced);
  if (!value) {
    return undefined;
  }
  const { dialect, orderBy, rowKey } = prepared;
  const members = IndexColumns(prepared, name);
  const terms = SortedTerms(members, name, descending);
  const isWhole =
    terms.length === 1 && Identity(terms[0].sql) === Identity(value.sql);
  const sorted: OrderTerm[] = isWhole
    ? terms
    : [{ sql: value.sql, descending }];
  const tied = { ...prepared, rowKey: rowKey && TieKeyOf(dialect, rowKey) };
  return {
    ...prepared,
    orderBy: [...sorted, ...orderBy, ...TieBreak(tied, sorted)],
  };
};

/** The rows to look up, with a sorted page as a derived table where the engine would look up the rows it leaves out. */
function ToLookUp(relation: Relation, context: DecodingContext): Relation {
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

/** Whether the lookups that follow are given the rows of a table, and are read once for each. */
function LooksUpTableRows(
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
 * Applies the filters, and the sorts a bound follows, that come after lookups and read nothing the
 * lookups answer, so that only the rows they leave are looked up: a lookup answers one row for each
 * it is given, in their order. A sort no bound or filter follows stays, since it leaves every row.
 * Nothing where no stage can go first.
 */
export function AheadOfLookups(
  relation: Relation,
  stages: readonly QueryStage[],
  context: DecodingContext,
): Folding | undefined {
  const count = stages.findIndex(({ stage }) => stage !== "lookup");
  if (count <= 0 || !LooksUpTableRows(relation, context)) {
    return undefined;
  }
  const lookups = stages.slice(0, count);
  const replaced = new Set(
    lookups.map((stage) => LookupKeysOf(stage).localKey),
  );
  let ahead: Folding | undefined;
  let current: Relation | undefined = relation;
  let choosesRows = false;
  for (const [index, stage] of stages.slice(count).entries()) {
    const apply = STAGES_AHEAD.get(stage.stage);
    const from: Relation = { ...current };
    current = context.attempt(() => apply?.(from, stage, context, replaced));
    if (!current) {
      break;
    }
    choosesRows ||= stage.stage === "filter" || stage.stage === "orderBy";
    if (choosesRows && stage.stage !== "orderBy") {
      ahead = {
        relation: current,
        stages: [...lookups, ...stages.slice(count + index + 1)],
      };
    }
  }
  return ahead && { ...ahead, relation: ToLookUp(ahead.relation, context) };
}
