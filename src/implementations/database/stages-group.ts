import assert from "node:assert";
import type { QueryStage } from "@antelopejs/interface-database/common";

import { int, type Sql } from "../../statement";
import { FLOAT, IsOpaque, OPAQUE, type SqlType } from "./types";
import { type Compiled, LeavesOf, OverMembers } from "./sql";
import { RecordRows } from "./mapped-record";
import { DecodeFunction, RecordedLambda } from "./value";
import { FIRST_OPERAND, RequireOperand } from "./stage";
import type { PipelineStage, PipelineStageMap } from "./pipeline";
import type { DecodingContext, SubqueryProvider } from "./context";
import { BuildDocument } from "./row-source";
import { Deduplicable } from "./stages-aggregate";
import {
  CurrentValue,
  IndexColumns,
  type IndexedMember,
  LiftInto,
  type Relation,
  SetProjection,
} from "./relation";
import { AbsorbOrder } from "./render";
import type { RelationFlag } from "./relation-flags";
import {
  HeldStreamProvider,
  type StreamReads,
  SubStreamProvider,
} from "./sub-stream";
import { Cast } from "./coerce";
import { AsJson } from "./readings";
import { Prepare } from "./wrap";
import { IsString } from "./guards";
import { OptionsOf } from "./utils";

/** Everything that blocks a whole-stream aggregate. */
const GROUP_BLOCKERS: readonly RelationFlag[] = [
  "projection",
  "limit",
  "offset",
  "distinct",
  "aggregated",
];

function GroupName(stage: QueryStage): string {
  const name: unknown = OptionsOf(stage)?.index;
  assert(
    IsString(name),
    "The 'group' stage is missing the index or field to group on",
  );
  return name;
}

/** The kinds of key part beside which MySQL keeps a declared -0 and 0 in groups of their own. */
const SPLITS_ZERO_BESIDE: ReadonlySet<SqlType["kind"]> = new Set([
  "text",
  "array",
  "json",
]);

/**
 * Whether an engine would keep a negative zero of a part of the group key apart from 0: an opaque
 * JSON part, whose text MariaDB groups as is, and a declared number beside a text or JSON part, which
 * MySQL groups by sign. The `GROUP BY` reads such a part as 0, and any other bare, so a key of
 * declared numbers, booleans and timestamps is still one an index can serve.
 */
function SplitsZero(
  members: readonly IndexedMember[],
): (part: Compiled) => boolean {
  const values = members.flatMap(({ value }) => LeavesOf(value));
  const isMixed =
    values.length > 1 &&
    values.some(({ type }) => SPLITS_ZERO_BESIDE.has(type.kind));
  return ({ type }) => IsOpaque(type) || isMixed;
}

/** Each value the key is built from, read another way. */
function OverKey(
  members: readonly IndexedMember[],
  read: (value: Compiled) => Compiled,
): IndexedMember[] {
  return members.map((member) => ({
    ...member,
    value: OverMembers(member.value, read),
  }));
}

/**
 * The key the mapper reads, with a negative zero read as 0 in every part: one part is the value
 * itself; a compound index is a document of its parts, by field name.
 */
function GroupValue(
  members: readonly IndexedMember[],
  context: DecodingContext,
): Compiled {
  const [only] = members;
  if (members.length === 1) {
    return only.value;
  }
  return BuildDocument(
    context.dialect,
    members.map((member) => ({ name: member.name, ...member.value })),
  );
}

/** The terms that tell apart two texts the others hold for equal, where the engine has such texts. */
function SizesOf(
  terms: readonly Compiled[],
  { dialect }: DecodingContext,
): Compiled[] {
  const { textSize } = dialect.sql.scalar;
  return textSize
    ? terms
        .filter(({ type }) => type.kind === "text")
        .map((term) => ({ sql: textSize(term.sql), type: FLOAT }))
    : [];
}

/**
 * The group's key, terms and folds as one row per group, and the mapper built over those rows, so a
 * `map` of a dedup's values reads them outside the select that aggregates them.
 */
function MappedOverFolds(
  grouped: Relation,
  key: Compiled,
  folds: readonly Compiled[],
  map: (provider: SubqueryProvider, key: Compiled) => Compiled,
  context: DecodingContext,
): Relation {
  const { dialect } = context;
  const members = [key, ...grouped.groupBy, ...folds];
  const row = dialect.sql.json.array(
    members.map((member) => AsJson(dialect, member).sql),
  );
  const selected = SetProjection(
    { ...grouped, aggregated: true },
    { sql: row, type: OPAQUE },
  );
  const held = Prepare(selected, GROUP_BLOCKERS, context);
  const list = CurrentValue(held).sql;
  const [ownKey, ...read] = members.map(({ type }, position) =>
    Cast(
      dialect,
      { sql: dialect.sql.json.at(list, int(position)), type: OPAQUE },
      type,
    ),
  );
  const count = grouped.groupBy.length;
  const terms = read.slice(0, count).map((term) => term.sql);
  const provider = HeldStreamProvider(
    { grouped, terms, folds: read.slice(count) },
    context,
  );
  return SetProjection(held, map(provider, ownKey));
}

/**
 * Folds the stream into one row per group, with the mapper's result as each row's value: one
 * `GROUP BY` over the rows the pipeline selected, whose select list holds the mapper's aggregates.
 *
 * The grouping is settled before the mapper is decoded, so no decoded value is discarded. Each
 * part of the index is a term, and the mapper reaches only the group value, built from those terms,
 * and sub-stream aggregates. So the statement stays valid under `ONLY_FULL_GROUP_BY` wherever each
 * term is a bare column, a declared field; a term the server computes, such as an overflow member,
 * relies on the session pin leaving that mode off.
 *
 * The relation is left `aggregated` and not `single`: a later `count()` wraps and counts the groups.
 * A group keeps no order of the rows ahead of it, which a group's rows are collected without and
 * both engines drop from a derived table a `GROUP BY` reads, so the order is dropped in place. A
 * mapped record is read by its members through {@link RecordRows}.
 */
const GroupStage: PipelineStage = (relation, stage, context) => {
  const name = GroupName(stage);
  const mapper = RecordedLambda(stage, FIRST_OPERAND);
  const prepared =
    RecordRows(relation, mapper, context) ??
    Prepare(relation, GROUP_BLOCKERS, context);
  AbsorbOrder(prepared);
  const { rows } = context.dialect.sql;
  const lift = LiftInto(prepared.joins, context.dialect, () =>
    context.nextAlias(),
  );
  const read = IndexColumns(prepared, name);
  const splits = SplitsZero(read);
  const whole = (part: Compiled) => Deduplicable(context.dialect, part);
  const term = (part: Compiled) => (splits(part) ? whole(part) : part);
  const columns = lift
    ? OverKey(read, (part) => ({ sql: lift(term(part).sql), type: part.type }))
    : read;
  const parts = OverKey(columns, (part) =>
    lift && splits(part) ? part : whole(part),
  );
  const aggregated = OverKey(parts, ({ sql: part, type }) => ({
    sql: rows.termOfGroup(part),
    type,
  }));
  const value = context.groupKey(
    GroupValue(parts, context),
    GroupValue(rows.aggregatesGroupTerms ? aggregated : parts, context),
  );
  const leaves = columns.flatMap(({ value: part }) => LeavesOf(part));
  const terms = lift ? leaves : leaves.map(term);
  prepared.groupBy.push(...terms, ...SizesOf(terms, context));
  const joins: Sql[] = [];
  const reads: StreamReads = { folds: [], mapsValues: false };
  const map = (provider: SubqueryProvider, key: Compiled) =>
    RequireOperand(
      DecodeFunction(mapper, context, [provider, key]),
      stage,
      FIRST_OPERAND,
    );
  const mapped = context.mappingGroup(value, () =>
    map(SubStreamProvider(prepared, value, joins, reads, context), value),
  );
  prepared.joins.push(...joins);
  if (reads.mapsValues) {
    return MappedOverFolds(prepared, value, reads.folds, map, context);
  }
  const grouped = SetProjection(prepared, mapped);
  grouped.aggregated = true;
  return grouped;
};

export const GROUP_STAGES: PipelineStageMap = {
  group: GroupStage,
};
