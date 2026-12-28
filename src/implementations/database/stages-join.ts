import assert from "node:assert";
import { IsQuery } from "@antelopejs/interface-database";
import type { QueryStage } from "@antelopejs/interface-database/common";
import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";

import type { Dialect } from "../../dialect";
import type { InPlaceSyntax } from "../../dialect/sql-in-place-types";
import { HoldsSubselect, Identity, int, type Sql, sql } from "../../statement";
import { Compare, SortTerms } from "./json";
import { UnifyOperands } from "./coerce";
import { DecodeFunction, RecordedLambda } from "./value";
import { IndexedReads, type JoinedSide, KeyedSide } from "./join-key";
import { WithFirstIds } from "./first-ids";
import { AsJson, ConditionOf, Holds } from "./readings";
import type { DecodingContext } from "./context";
import { NamedField, type RowSource } from "./row-source";
import type { PipelineStage, PipelineStageMap } from "./pipeline";
import { FIRST_OPERAND, RequireOperand, SECOND_OPERAND } from "./stage";
import { type Compiled, QualifiedColumn, ReadsColumn } from "./sql";
import {
  ArrayOf,
  IsArray,
  IsOpaque,
  JsonOf,
  type KeyTypes,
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
import { BuildRoot, IsTableRead, type RootSelection } from "./selection";
import { Aggregated } from "./subquery";
import {
  FromItem,
  type JoinKind,
  JoinOn,
  Nested,
  NestedBeside,
  Render,
} from "./render";
import { HasFlag, type RelationFlag, WHERE_BLOCKERS } from "./relation-flags";
import { SINGLE_ROW } from "./row-window";
import { InPlaceFor, Prepare, Walked } from "./wrap";
import { Assert, IsString } from "./guards";
import { ID_COLUMN, INSTANCE_COLUMN, OptionsOf } from "./utils";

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

type DerivedSide = Pick<JoinedSide, "relation" | "present">;

/** The rows of `value` as a derived table, each beside a constant where they are of an external relation with no key. */
function NestedSide(value: Relation, context: DecodingContext): DerivedSide {
  const external = value.origin?.model.external;
  if (!external || external.key) {
    return { relation: Nested(value, context) };
  }
  const { relation, columns } = NestedBeside(
    value,
    [int(1)],
    "_present",
    context,
  );
  return { relation, present: columns[0] };
}

function WalkedSide(
  value: Relation,
  inPlace: InPlaceSyntax,
  context: DecodingContext,
): DerivedSide {
  const { relation, rowNumber } = Walked(value, inPlace, context);
  return { relation, present: rowNumber };
}

/**
 * Compiles the query being joined, from its own root, and the condition its rows join on. A read
 * of a whole table the adapter owns joins the table itself, so the condition reads its key columns
 * as a filter does and the instance it reads is part of the condition, unless no index serves an
 * equality the engine would then compute once per pair of rows; anything else joins its subselect,
 * or, where it reads the outer row and the engine reads no outer column inside a derived table, a
 * walk of its rows.
 */
function JoinedSide(
  stage: QueryStage,
  left: RowSource,
  context: DecodingContext,
  leftRows: number | undefined,
): JoinedSide {
  const right: unknown = stage.args[FIRST_OPERAND];
  assert(
    IsQuery(right),
    "The 'join' stage takes another query to join against",
  );
  const stages = right.build();
  const root = IsTableRead(stages) ? BuildRoot(stages, context) : undefined;
  if (!root || root.external) {
    const { value, readsOuterRow } = context.readingOuterRow(
      () => root?.relation ?? context.relation(stages),
    );
    const inPlace = InPlaceFor(context, readsOuterRow);
    const { relation, present } = inPlace
      ? WalkedSide(value, inPlace, context)
      : NestedSide(value, context);
    return {
      relation,
      item: FromItem(relation.from, relation.alias),
      on: Condition(stage, [left, relation.source], context),
      looksUp: false,
      present,
    };
  }
  const condition = Condition(stage, [left, root.relation.source], context);
  const byColumn = LooksUp(root, condition);
  const keyed = byColumn
    ? undefined
    : KeyedSide(
        RecordedLambda(stage, SECOND_OPERAND),
        root,
        left,
        context,
        leftRows,
      );
  return (
    keyed ?? {
      relation: root.relation,
      item: FromItem(root.relation.from, root.relation.alias),
      on: InstanceScoped(root, condition, context.dialect),
      looksUp:
        context.dialect.sql.rows.lookupJoin !== undefined &&
        (byColumn || LooksUpExpression(root.relation, condition)),
    }
  );
}

/**
 * A row whose *document* is SQL NULL when the row is missing, which is what a missed `LEFT JOIN`
 * row reads as: a field of one is already SQL NULL, where the document over its columns would be
 * `{}`. `present`, never NULL on a row that is there, is the test.
 */
class NullableRowSource implements RowSource {
  public constructor(
    private readonly inner: RowSource,
    private readonly present: Sql,
  ) {}

  public field(name: string, def?: Compiled): Compiled {
    return this.inner.field(name, def);
  }

  public dynamicField(key: Compiled, def?: Compiled): Compiled {
    return this.inner.dynamicField(key, def);
  }

  public toJson(): Compiled {
    const document = this.inner.toJson();
    return {
      sql: sql`(CASE WHEN ${this.present} IS NOT NULL THEN ${document.sql} END)`,
      type: document.type,
    };
  }

  public keyTypes(): KeyTypes | undefined {
    return this.inner.keyTypes();
  }
}

/**
 * The source the mapper reads the right row through, wrapped only where a missed row is possible.
 * A value-mode right needs no wrapper: its projected column is SQL NULL on a miss.
 */
function MapperSource(
  { relation: { source, origin }, present }: JoinedSide,
  flavour: JoinFlavour,
): RowSource {
  if (!flavour.nullable || !origin) {
    return source;
  }
  return new NullableRowSource(source, present ?? source.field(ID_COLUMN).sql);
}

/** Brings a second query into the pipeline as a `JOIN`, with the mapper's result as the projection. */
const JoinStage: PipelineStage = (relation, stage, context) => {
  const flavour = FlavourOf(stage);
  const leftRows =
    relation.single || relation.idBound ? SINGLE_ROW : relation.limit;
  const prepared = Prepare(relation, JOIN_BLOCKERS, context);
  const side = JoinedSide(stage, prepared.source, context, leftRows);
  const { lookupJoin } = context.dialect.sql.rows;
  const kind = side.looksUp && !flavour.nullable ? lookupJoin : undefined;
  prepared.joins.push(JoinOn(kind ?? flavour.kind, side.item, side.on));
  prepared.rowKey = undefined;
  prepared.idBound = false;
  const mapped = DecodeFunction(
    RecordedLambda(stage, MAPPER_OPERAND),
    context,
    [prepared.source, MapperSource(side, flavour)],
  );
  return SetProjection(prepared, RequireOperand(mapped, stage, MAPPER_OPERAND));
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

interface LookupKeys {
  localKey: string;
  otherKey: string;
}

export function LookupKeysOf(stage: QueryStage): LookupKeys {
  const localKey: unknown = OptionsOf(stage)?.localKey;
  const otherKey: unknown = OptionsOf(stage)?.otherKey;
  assert(
    IsString(localKey) && IsString(otherKey),
    "The 'lookup' stage names the local key and the other key with strings",
  );
  return { localKey, otherKey };
}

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

/** Compiles the query the key points at, from its own root, to take one more predicate. */
function LookedUp(stage: QueryStage, context: DecodingContext): Relation {
  const other: unknown = stage.args[FIRST_OPERAND];
  assert(
    IsQuery(other),
    "The 'lookup' stage takes another query to read the key from",
  );
  return context.relation(other.build());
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
 * The source {@link Correlate} may push onto below a plain projection, so the other key stays a
 * column of the table; nothing where it has to sit above it, or where the projection takes it away.
 */
function Correlatable(
  right: Relation,
  otherKey: string,
): RowSource | undefined {
  const { plain } = right;
  return plain &&
    !HasFlag(right, PUSHDOWN_BLOCKERS) &&
    !IsTakenAway(plain, otherKey)
    ? plain.source
    : undefined;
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
  const other = LookedUp(stage, context);
  const under = Correlatable(other, keys.otherKey);
  const right = under ? other : Prepare(other, WHERE_BLOCKERS, context);
  const key = NamedField(context.dialect, under ?? right.source, keys.otherKey);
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
