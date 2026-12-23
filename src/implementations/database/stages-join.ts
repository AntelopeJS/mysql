import assert from "node:assert";
import { IsQuery } from "@antelopejs/interface-database";
import type { QueryStage } from "@antelopejs/interface-database/common";
import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";

import type { Dialect } from "../../dialect";
import { Identity, type Sql, ident, join, sql } from "../../statement";
import { Compare, EqualityKey, SortTerms } from "./json";
import { Cast, UnifyOperands } from "./coerce";
import { DecodeFunction, RecordedLambda } from "./value";
import { IndexedReads, type JoinedSide, KeyedSide } from "./join-key";
import { AsJson, Holds, Predicate } from "./readings";
import type { DecodingContext } from "./context";
import { NamedField, type RowSource } from "./row-source";
import type { PipelineStage, PipelineStageMap } from "./pipeline";
import { FIRST_OPERAND, RequireOperand, SECOND_OPERAND } from "./stage";
import {
  type Compiled,
  type Equality,
  QualifiedColumn,
  ReadsColumn,
} from "./sql";
import {
  ArrayOf,
  IsArray,
  IsJsonBacked,
  IsOpaque,
  JsonOf,
  type KeyTypes,
  MergeKeyTypes,
  OPAQUE,
  type SqlType,
} from "./types";
import {
  CurrentValue,
  OUTPUT_COLUMN,
  type Relation,
  RequireOrigin,
  SetProjection,
} from "./relation";
import { InstanceLookupColumns } from "./plan";
import { BuildRoot, IsTableRead, type RootSelection } from "./selection";
import { Aggregated } from "./subquery";
import {
  FromItem,
  HasFlag,
  type JoinKind,
  JoinOn,
  Nested,
  type RelationFlag,
  Render,
  WHERE_BLOCKERS,
} from "./render";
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
    : Predicate(dialect, matched).sql;
  return sql`(${truth})`;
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
    const relation = inPlace
      ? Walked(value, inPlace, context).relation
      : Nested(value, context);
    return {
      relation,
      item: FromItem(relation.from, relation.alias),
      on: Condition(stage, [left, relation.source], context),
      looksUp: false,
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
 * `{}`. `_id`, never NULL on a row that is there, is the test.
 */
class NullableRowSource implements RowSource {
  public constructor(private readonly inner: RowSource) {}

  public field(name: string, def?: Compiled): Compiled {
    return this.inner.field(name, def);
  }

  public dynamicField(key: Compiled, def?: Compiled): Compiled {
    return this.inner.dynamicField(key, def);
  }

  public toJson(): Compiled {
    const document = this.inner.toJson();
    const present = this.inner.field(ID_COLUMN).sql;
    return {
      sql: sql`(CASE WHEN ${present} IS NOT NULL THEN ${document.sql} END)`,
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
function MapperSource(right: Relation, flavour: JoinFlavour): RowSource {
  if (!flavour.nullable || !right.origin) {
    return right.source;
  }
  return new NullableRowSource(right.source);
}

/** Brings a second query into the pipeline as a `JOIN`, with the mapper's result as the projection. */
const JoinStage: PipelineStage = (relation, stage, context) => {
  const flavour = FlavourOf(stage);
  const leftRows =
    relation.single || relation.idBound ? SINGLE_ROW : relation.limit;
  const prepared = Prepare(relation, JOIN_BLOCKERS, context);
  const side = JoinedSide(stage, prepared.source, context, leftRows);
  const right = side.relation;
  const { lookupJoin } = context.dialect.sql.rows;
  const kind = side.looksUp && !flavour.nullable ? lookupJoin : undefined;
  prepared.joins.push(JoinOn(kind ?? flavour.kind, side.item, side.on));
  prepared.idBound = false;
  const mapped = DecodeFunction(
    RecordedLambda(stage, MAPPER_OPERAND),
    context,
    [prepared.source, MapperSource(right, flavour)],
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

function KeysOf(stage: QueryStage): LookupKeys {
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
 * The elements of a list key, which the correlation reads as a list of itself where it stores a
 * bare scalar. An object has none, since no column of a scalar type equals one.
 */
function ElementList(dialect: Dialect, local: Sql): Sql {
  const { json } = dialect.sql;
  return sql`(CASE WHEN ${json.is(local, ["array"])} THEN ${local} WHEN ${json.is(local, ["object"])} THEN ${json.emptyArray} ELSE ${json.array([local])} END)`;
}

/** Where a list key's elements are looked up, and the columns of the key that orders the rows found. */
interface Sought extends Equality {
  readonly key: readonly Sql[];
}

/**
 * The column a list key's elements are looked up in, and one element as that column holds it, cut to
 * the width of `_id` where that is the column. Nothing where the engine needs an index over the
 * column and has none, or where the elements would have to be converted to the type of an external
 * relation's column that no index leads with.
 */
function SoughtIn(
  right: Relation,
  other: Compiled,
  element: Sql,
): Sought | undefined {
  const { table, alias, dialect } = right;
  const { needsIndex, converts } = dialect.sql.rows.among;
  const { native } = other;
  if (native) {
    const { sql: column, bind, lookup } = native;
    const value = bind(element, "=");
    if (lookup && converts) {
      return { column, value, key: lookup };
    }
    if (needsIndex || value !== element) {
      return undefined;
    }
  }
  const [{ column, value }] = EqualityKey(dialect, other, element) ?? [
    { column: other.sql, value: element },
  ];
  const spelled = Identity(column);
  const indexed =
    table && !right.crossInstance ? InstanceLookupColumns(table.plan) : [];
  const lookedUp = indexed.find(
    (name) => spelled === Identity(QualifiedColumn(alias, name)),
  );
  if (needsIndex && !lookedUp) {
    return undefined;
  }
  const { limits } = dialect.names;
  const key = [QualifiedColumn(alias, ID_COLUMN)];
  return lookedUp === ID_COLUMN && limits
    ? { column, value: dialect.sql.scalar.left(value, limits.id), key }
    : { column, value, key };
}

/** The relation read through the keys of the rows `found` holds on, sorted alone. */
function ReadByKey(
  right: Relation,
  found: Sql,
  key: readonly Sql[],
  inKeyOrder: (keys: Sql, alias: string, table: Sql) => Sql,
  context: DecodingContext,
): void {
  const keys = context.nextAlias();
  const parts = key.map((column, part) => ({ column, name: `_key${part}` }));
  const selected = parts.map(
    ({ column, name }) => sql`${column} AS ${ident(name)}`,
  );
  const table = FromItem(right.from, right.alias);
  right.from = inKeyOrder(
    sql`SELECT ${join(selected, sql`, `)} FROM ${table} WHERE ${found} ORDER BY ${join(key, sql`, `)}`,
    keys,
    right.from,
  );
  right.where.push(
    ...parts.map(
      ({ column, name }) => sql`(${column} = ${QualifiedColumn(keys, name)})`,
    ),
  );
}

/** Keeps the rows `found` holds on, in the order of `key` after the terms they have. */
function KeepByKey(
  right: Relation,
  found: Sql,
  key: readonly Sql[],
  context: DecodingContext,
): void {
  const { json, rows } = right.dialect.sql;
  const { inKeyOrder } = rows.among;
  const isOrdered = right.orderBy.length > 0;
  if (inKeyOrder && !right.table && !isOrdered && key.length > 0) {
    ReadByKey(right, found, key, inKeyOrder, context);
    return;
  }
  const descending = isOrdered && json.inPlace?.reversesTies === true;
  right.where.push(found);
  right.orderBy.push(...key.map((column) => ({ sql: column, descending })));
}

/**
 * Narrows a looked-up table to the rows an index finds by the elements of a list key. The
 * correlation still decides the rows. A key of a JSON type is left alone: it also equals a null or
 * a container, which its key columns do not tell apart.
 */
function NarrowToElements(
  right: Relation,
  other: Compiled,
  local: Compiled,
  context: DecodingContext,
): void {
  const { dialect } = right;
  if (IsJsonBacked(other.type)) {
    return;
  }
  const list = ElementList(dialect, local.sql);
  const walk = dialect.sql.json.walk("elements", list, context.nextAlias());
  const element = Cast(dialect, { sql: walk.value, type: OPAQUE }, other.type);
  const sought = SoughtIn(right, other, element.sql);
  if (!sought) {
    return;
  }
  const { among } = dialect.sql.rows;
  const isConverted = other.native && sought.value !== element.sql;
  const texts =
    other.type.kind === "text" && !isConverted
      ? among.texts?.(list)
      : undefined;
  const found = among.test(
    sought.column,
    texts ?? walk.aggregate(sought.value),
  );
  if (among.ordersById) {
    KeepByKey(right, found, sought.key, context);
  } else {
    right.where.push(found);
  }
}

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
  right.where.push(form.correlate(dialect, unified.left, unified.right));
}

/**
 * The source {@link Correlate} may push onto below a plain projection, so the other key stays a
 * column of the table; nothing where it has to sit above it, or where the projection takes it away.
 */
function Correlatable(
  right: Relation,
  otherKey: string,
): RowSource | undefined {
  const isTakenAway = right.takenAway?.some(
    (name) => otherKey === name || otherKey.startsWith(`${name}.`),
  );
  return isTakenAway || HasFlag(right, PUSHDOWN_BLOCKERS)
    ? undefined
    : right.projectedFrom;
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
 * Replaces one key of each row with the row it points at, through a subselect correlated to the
 * row that the dialect brings in. `single` survives, because the relation is not wrapped on the
 * common path.
 */
const LookupStage: PipelineStage = (relation, stage, context, later) => {
  const keys = KeysOf(stage);
  const prepared = Prepare(relation, LOOKUP_BLOCKERS, context, later);
  const local = prepared.source.field(keys.localKey);
  const form = FormOf(local, keys.localKey);
  const other = LookedUp(stage, context);
  const under = Correlatable(other, keys.otherKey);
  if (under) {
    const key = NamedField(context.dialect, under, keys.otherKey);
    Correlate(other, key, local, form, context);
  }
  const right = under ? other : Prepare(other, WHERE_BLOCKERS, context);
  if (!under) {
    const key = NamedField(context.dialect, right.source, keys.otherKey);
    Correlate(right, key, local, form, context);
  }
  const answer = CurrentValue(right);
  const subselect = form.subselect(SetProjection(right, answer), context);
  const read = context.dialect.sql.rows.lookup(
    subselect,
    context.nextAlias(),
    OUTPUT_COLUMN,
  );
  if (read.join) {
    prepared.joins.push(read.join);
  }
  const looked: Compiled = {
    sql: read.value,
    type: form.replaced(answer.type),
  };
  return SetProjection(
    prepared,
    Replaced(context.dialect, CurrentValue(prepared), keys.localKey, looked),
  );
};

/** The stages that bring a second query into the pipeline beside the one it is folding. */
export const JOIN_STAGES: PipelineStageMap = {
  join: JoinStage,
  lookup: LookupStage,
};
