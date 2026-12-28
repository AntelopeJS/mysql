import assert from "node:assert";
import { IsQuery } from "@antelopejs/interface-database";
import type { QueryStage } from "@antelopejs/interface-database/common";
import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";

import type { Dialect } from "../../dialect";
import {
  HoldsSubselect,
  Identity,
  join,
  ReadsTable,
  type Sql,
  sql,
} from "../../statement";
import { Compare, SortTerms } from "./json";
import { UnifyOperands } from "./coerce";
import { DecodeFunction, RecordedLambda } from "./value";
import { IndexedReads, type JoinedItem, KeyedSide } from "./join-key";
import { ReadingKept } from "./kept-fields";
import {
  type JoinedDocument,
  JoinedDocumentOf,
  ProjectedRowSource,
  ProjectedTableOf,
  StoredMember,
} from "./projected-table";
import { MapperSource, NestedSide, WalkedSide } from "./derived-side";
import { WithFirstIds } from "./first-ids";
import { AsJson, ConditionOf, Holds } from "./readings";
import type { DecodingContext } from "./context";
import { NamedField, type RowSource } from "./row-source";
import type { PipelineStage, PipelineStageMap } from "./pipeline";
import {
  FIRST_OPERAND,
  LookupKeysOf,
  RequireOperand,
  SECOND_OPERAND,
} from "./stage";
import { type Compiled, QualifiedColumn, ReadsColumn } from "./sql";
import {
  ArrayOf,
  IsArray,
  IsOpaque,
  JsonOf,
  MergeKeyTypes,
  type SqlType,
} from "./types";
import {
  CurrentValue,
  LiftInto,
  OUTPUT_COLUMN,
  type PlainProjection,
  type Relation,
  RequireOrigin,
  SetProjection,
} from "./relation";
import { InstanceLookupColumns } from "./plan";
import { NarrowToElements } from "./lookup-elements";
import {
  BuildRoot,
  IsTableRead,
  type RootSelection,
  StagesOfTable,
} from "./selection";
import { Aggregated } from "./subquery";
import { FromItem, type JoinKind, JoinOn, Render } from "./render";
import { HasFlag, type RelationFlag, WHERE_BLOCKERS } from "./relation-flags";
import { SINGLE_ROW } from "./row-window";
import { InPlaceFor, Prepare } from "./wrap";
import { Assert } from "./guards";
import { INSTANCE_COLUMN, OptionsOf } from "./utils";

const MAPPER_OPERAND = 2;

/**
 * Everything that has already decided *which rows* there are blocks a join, which changes their
 * count. `ordered` does not: the order is kept, and wrapping would only lose it.
 */
const JOIN_BLOCKERS: readonly RelationFlag[] = [
  "projection",
  "limit",
  "offset",
  "distinct",
  "aggregated",
];

/** What one of the two joins is: `nullable` says whether the mapper's right row can be missing. */
interface JoinFlavour {
  kind: JoinKind;
  nullable: boolean;
}

const INNER_FLAVOUR: JoinFlavour = { kind: "JOIN", nullable: false };
const OUTER_FLAVOUR: JoinFlavour = { kind: "LEFT JOIN", nullable: true };

function FlavourOf(stage: QueryStage): JoinFlavour {
  return OptionsOf(stage)?.innerOnly === true ? INNER_FLAVOUR : OUTER_FLAVOUR;
}

/**
 * Whether an index looks each row of a table joined as itself up: one keyed by a column the
 * condition names right after `_instance`.
 */
function LooksUp(root: RootSelection, condition: Sql): boolean {
  const { alias } = root.relation;
  return InstanceLookupColumns(RequireOrigin(root.relation).plan).some(
    (column) => ReadsColumn(condition, alias, column),
  );
}

/** {@link LooksUp} on an engine whose index is built over an expression: one the condition spells. */
function LooksUpExpression(table: Relation, condition: Sql): boolean {
  const text = Identity(condition);
  return IndexedReads(table)
    .flatMap((read) => SortTerms(table.dialect, read))
    .some((term) => text.includes(Identity(term)));
}

/**
 * A condition on a table joined as itself, restricted to the instance the table is read in. Where
 * no index looks each row up, the restriction leaves the server free to hash join the instance.
 */
function InstanceScoped(
  root: RootSelection,
  condition: Sql,
  dialect: Dialect,
): Sql {
  if (root.instance === CROSS_INSTANCE) {
    return condition;
  }
  const instance = QualifiedColumn(root.relation.alias, INSTANCE_COLUMN);
  const lookup = LooksUp(root, condition);
  const scope = dialect.sql.rows.joinScope(instance, root.instance.sql, lookup);
  return sql`(${scope} AND ${condition})`;
}

/**
 * Binds both lambda parameters to the two row sources, which leaves the condition two columns. An
 * engine that evaluates the condition once per pair of rows reads its `holds`, which rejects most
 * pairs in one read. One that hash joins computes every equality of the condition once per row as
 * a key, so it reads the exact condition, whose one equality is the only key.
 */
function Condition(
  stage: QueryStage,
  sources: RowSource[],
  context: DecodingContext,
): Sql {
  const body = DecodeFunction(
    RecordedLambda(stage, SECOND_OPERAND),
    context,
    sources,
  );
  const matched = RequireOperand(body, stage, SECOND_OPERAND);
  const { dialect } = context;
  const truth = dialect.sql.rows.nestedLoopJoin
    ? Holds(dialect, matched)
    : ConditionOf(dialect, matched);
  return sql`(${truth})`;
}

/** A join being compiled: its stage, its left rows, and the most of them where the compiler knows it. */
interface Joining {
  readonly stage: QueryStage;
  readonly left: RowSource;
  readonly leftRows: number | undefined;
  readonly flavour: JoinFlavour;
}

/** The query a join brings in, and its row as the mapper reads it. */
interface JoinedSide extends JoinedItem {
  readonly row: RowSource;
  /** The document that row reads, where the mapper decides whether the item holds it. */
  readonly document?: JoinedDocument;
}

/**
 * Joins a table the adapter owns as itself, so the condition reads its key columns as a filter does
 * and the instance it reads is part of the condition, unless no index serves an equality the engine
 * would then compute once per pair of rows. `joined` is its row as the condition reads it, and
 * `filters` what the table's own rows are chosen by beside their instance.
 */
function JoinedTable(
  { stage, left, leftRows }: Joining,
  root: RootSelection,
  joined: RowSource,
  filters: readonly Sql[],
  context: DecodingContext,
): JoinedItem {
  const { relation } = root;
  const condition = Condition(stage, [left, joined], context);
  const byColumn = LooksUp(root, condition);
  const keyed = byColumn
    ? undefined
    : KeyedSide(
        RecordedLambda(stage, SECOND_OPERAND),
        root,
        [left, joined],
        context,
        leftRows,
      );
  return (
    keyed ?? {
      item: FromItem(relation.from, relation.alias),
      on: join(
        [...filters, InstanceScoped(root, condition, context.dialect)],
        sql` AND `,
      ),
      looksUp:
        context.dialect.sql.rows.lookupJoin !== undefined &&
        (byColumn || LooksUpExpression(relation, condition)),
    }
  );
}

/**
 * Joins the table itself where `right`, the query of `stages`, only filters it and makes a document
 * of each row, which the mapper then makes of the rows that match. Nothing where the condition reads
 * what only the document answers, nor where a query computes a member, since each read of that
 * member would run it again.
 */
function JoinedProjection(
  joining: Joining,
  stages: QueryStage[],
  right: Relation,
  context: DecodingContext,
): JoinedSide | undefined {
  const { alias, joins, where } = right;
  const table = ProjectedTableOf(right, StagesOfTable(stages));
  if (
    !table ||
    joins.length > 0 ||
    HasFlag(right, ["ordered"]) ||
    ReadsTable(table.document.sql)
  ) {
    return undefined;
  }
  const root = BuildRoot(stages, context, alias);
  const filters = where.slice(root.relation.where.length);
  const filtered = { ...root, relation: { ...root.relation, where } };
  const item = ReadingKept(table.rows, table.kept, (joined) =>
    JoinedTable(joining, filtered, joined, filters, context),
  );
  if (!item) {
    return undefined;
  }
  const { nullable } = joining.flavour;
  const document = JoinedDocumentOf(table, nullable, context.nextAlias());
  const row = new ProjectedRowSource(table, document.value);
  return { ...item, row, document };
}

/**
 * Compiles the query being joined, from its own root, and the condition its rows join on. A read
 * of a whole table the adapter owns joins the table itself, and so does a projection of one that
 * {@link JoinedProjection} can read; anything else joins its subselect, or, where it reads the outer
 * row and the engine reads no outer column inside a derived table, a walk of its rows.
 */
function Joined(joining: Joining, context: DecodingContext): JoinedSide {
  const { stage, left, flavour } = joining;
  const other: unknown = stage.args[FIRST_OPERAND];
  assert(
    IsQuery(other),
    "The 'join' stage takes another query to join against",
  );
  const stages = other.build();
  const root = IsTableRead(stages) ? BuildRoot(stages, context) : undefined;
  if (root && !root.external) {
    return {
      ...JoinedTable(joining, root, root.relation.source, [], context),
      row: MapperSource(root, flavour.nullable),
    };
  }
  const { value, readsOuterRow } = context.readingOuterRow(
    () => root?.relation ?? context.relation(stages),
  );
  const projected = context.attempt(() =>
    JoinedProjection(joining, stages, value, context),
  );
  if (projected) {
    return projected;
  }
  const inPlace = InPlaceFor(context, readsOuterRow);
  const side = inPlace
    ? WalkedSide(value, inPlace, context)
    : NestedSide(value, context);
  const { relation } = side;
  return {
    item: FromItem(relation.from, relation.alias),
    on: Condition(stage, [left, relation.source], context),
    looksUp: false,
    row: MapperSource(side, flavour.nullable),
  };
}

/** Brings a second query into the pipeline as a `JOIN`, with the mapper's result as the projection. */
const JoinStage: PipelineStage = (relation, stage, context) => {
  const flavour = FlavourOf(stage);
  const leftRows =
    relation.single || relation.idBound ? SINGLE_ROW : relation.limit;
  const prepared = Prepare(relation, JOIN_BLOCKERS, context);
  const { source: left } = prepared;
  const side = Joined({ stage, left, leftRows, flavour }, context);
  const { lookupJoin } = context.dialect.sql.rows;
  const kind = side.looksUp && !flavour.nullable ? lookupJoin : undefined;
  prepared.rowKey = undefined;
  prepared.idBound = false;
  const mapped = DecodeFunction(
    RecordedLambda(stage, MAPPER_OPERAND),
    context,
    [left, side.row],
  );
  const projection = RequireOperand(mapped, stage, MAPPER_OPERAND);
  const item = side.document?.itemFor(side.item, projection.sql) ?? side.item;
  prepared.joins.push(JoinOn(kind ?? flavour.kind, item, side.on));
  return SetProjection(prepared, projection);
};

/**
 * What has already reshaped the rows blocks a lookup, and a row bound does not: the looked-up
 * subselect answers at most one row per row, so it changes no row count.
 */
const LOOKUP_BLOCKERS: readonly RelationFlag[] = [
  "projection",
  "distinct",
  "aggregated",
];

type Correlation = (dialect: Dialect, other: Compiled, local: Compiled) => Sql;
type Subselect = (right: Relation, context: DecodingContext) => Sql;

/**
 * The two shapes a lookup takes, chosen from the *declared* type of the local key: one row for a
 * scalar, every matching row for a list.
 */
interface LookupForm {
  correlate: Correlation;
  subselect: Subselect;
  replaced: (value: SqlType) => SqlType;
}

/** Bounds the subselect to one row, so a lookup never multiplies the rows it was given. */
function OneRow(right: Relation): Sql {
  right.limit = SINGLE_ROW;
  return Render(right);
}

/**
 * Collects every matching row into one JSON array, in the order the looked-up query asks for, as a
 * nested query is: the correlation reads the outer row.
 */
function CollectedRows(right: Relation, context: DecodingContext): Sql {
  return Aggregated({ relation: right, readsOuterRow: true }, context).sql;
}

const SINGLE_FORM: LookupForm = {
  correlate: (dialect, other, local) => Compare(dialect, other, local, "="),
  subselect: OneRow,
  replaced: (value) => value,
};

const COLLECTED_FORM: LookupForm = {
  correlate: (dialect, other, local) =>
    dialect.sql.json.keyHolds(local.sql, other.sql),
  subselect: CollectedRows,
  replaced: ArrayOf,
};

function FormOf(local: Compiled, key: string): LookupForm {
  Assert(
    !IsOpaque(local.type),
    () =>
      `The 'lookup' stage takes its form from the local key's declared type, and '${key}' has none;` +
      " declare it on the table, as an array to look up a list and as anything else for one row",
  );
  return IsArray(local.type) ? COLLECTED_FORM : SINGLE_FORM;
}

/** The stages of the query the key points at, which compile from its own root to take one more predicate. */
function LookedUp(stage: QueryStage): QueryStage[] {
  const other: unknown = stage.args[FIRST_OPERAND];
  assert(
    IsQuery(other),
    "The 'lookup' stage takes another query to read the key from",
  );
  return other.build();
}

/**
 * {@link WHERE_BLOCKERS} without the projection, which a plain one survives: its columns are still
 * addressable, and the correlation is tested before the projection applies.
 */
const PUSHDOWN_BLOCKERS: readonly RelationFlag[] = WHERE_BLOCKERS.filter(
  (flag) => flag !== "projection",
);

/**
 * Pushes the correlation onto the looked-up relation. The other key is a {@link NamedField}, so the
 * correlation reaches the key column an index over `title.fr` holds. A scalar key against a list on
 * the other side matches a row whose list holds it.
 */
function Correlate(
  right: Relation,
  other: Compiled,
  local: Compiled,
  form: LookupForm,
  context: DecodingContext,
): void {
  const dialect = right.dialect;
  if (IsArray(other.type) && !IsArray(local.type)) {
    const element = AsJson(dialect, local).sql;
    right.where.push(dialect.sql.json.keyHolds(other.sql, element));
    return;
  }
  if (IsArray(local.type)) {
    NarrowToElements(right, other, local, context);
  }
  const unified = UnifyOperands(dialect, other, local);
  if (unified.present) {
    right.where.push(unified.present);
  }
  right.where.push(form.correlate(dialect, unified.left, unified.right));
}

/**
 * Whether a `without` leaves no `key` to match, one behind a `pluck` also where the two keep none.
 * A `pluck` alone leaves the stored column to match on.
 */
function IsTakenAway(
  { picked, removed }: PlainProjection,
  key: string,
): boolean {
  const holds = (names: readonly string[]) =>
    names.some((name) => key === name || key.startsWith(`${name}.`));
  return (
    holds(removed) ||
    (removed.length > 0 && picked !== undefined && !holds(picked))
  );
}

/**
 * The other key {@link Correlate} may push onto below the projection of `stages`, so it stays a
 * column of the table; nothing where it has to sit above, or where the projection takes it away.
 * A stage past a plain projection reads its documents, and so does the key from there on.
 */
function KeyBeneath(
  right: Relation,
  stages: QueryStage[],
  otherKey: string,
): Compiled | undefined {
  const { dialect, plain } = right;
  const last = stages.at(-1)?.stage;
  if (!plain || (last !== "pluck" && last !== "without")) {
    const table = ProjectedTableOf(right, StagesOfTable(stages));
    return table && StoredMember(table, otherKey);
  }
  return HasFlag(right, PUSHDOWN_BLOCKERS) || IsTakenAway(plain, otherKey)
    ? undefined
    : NamedField(dialect, plain.source, otherKey);
}

/** The left document with one key set to what the lookup found, SQL NULL setting a JSON null. */
function Replaced(
  dialect: Dialect,
  document: Compiled,
  key: string,
  value: Compiled,
): Compiled {
  const entry: [string, Sql] = [key, AsJson(dialect, value).sql];
  return {
    sql: dialect.sql.json.setKeys(AsJson(dialect, document).sql, [entry]),
    type: MergeKeyTypes(document.type, JsonOf({ [key]: value.type })),
  };
}

/**
 * The local key as the looked-up query compares it: beside the left row, on an engine that reads a
 * value of a document by a query. Inside the looked-up one, that query would run for each row there.
 */
function BesideLeft(
  left: Relation,
  local: Compiled,
  context: DecodingContext,
): Compiled {
  const lift = HoldsSubselect(local.sql)
    ? LiftInto(left.joins, context.dialect, () => context.nextAlias())
    : undefined;
  return lift ? { sql: lift(local.sql), type: local.type } : local;
}

/**
 * Replaces one key of each row with the row it points at, through a subselect correlated to the
 * row that the dialect brings in. `single` survives, because the relation is not wrapped on the
 * common path.
 */
const LookupStage: PipelineStage = (relation, stage, context, later) => {
  const keys = LookupKeysOf(stage);
  const prepared = Prepare(relation, LOOKUP_BLOCKERS, context, later);
  const local = prepared.source.field(keys.localKey);
  const form = FormOf(local, keys.localKey);
  const stages = LookedUp(stage);
  const other = context.relation(stages);
  const under = KeyBeneath(other, stages, keys.otherKey);
  const right = under ? other : Prepare(other, WHERE_BLOCKERS, context);
  const key = under ?? NamedField(context.dialect, right.source, keys.otherKey);
  const first =
    form === SINGLE_FORM
      ? WithFirstIds(prepared, right, key, keys.localKey, context)
      : undefined;
  if (!first) {
    const beside = BesideLeft(prepared, local, context);
    Correlate(right, key, beside, form, context);
  }
  const left = first ?? prepared;
  const answer = CurrentValue(right);
  const subselect = form.subselect(SetProjection(right, answer), context);
  const read = context.dialect.sql.rows.lookup(
    subselect,
    context.nextAlias(),
    OUTPUT_COLUMN,
  );
  if (read.join) {
    left.joins.push(read.join);
  }
  const looked: Compiled = {
    sql: read.value,
    type: form.replaced(answer.type),
  };
  return SetProjection(
    left,
    Replaced(context.dialect, CurrentValue(left), keys.localKey, looked),
  );
};

/** The stages that bring a second query into the pipeline beside the one it is folding. */
export const JOIN_STAGES: PipelineStageMap = {
  join: JoinStage,
  lookup: LookupStage,
};
