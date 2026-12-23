import assert from "node:assert";
import type { QueryStage } from "@antelopejs/interface-database/common";

import type { Sql } from "../../statement";
import { IsOpaque, type SqlType } from "./types";
import { type Compiled, LeavesOf, OverMembers } from "./sql";
import { RecordRows } from "./mapped-record";
import { DecodeFunction, RecordedLambda } from "./value";
import { FIRST_OPERAND, RequireOperand } from "./stage";
import type { PipelineStage, PipelineStageMap } from "./pipeline";
import type { DecodingContext } from "./context";
import { BuildDocument } from "./row-source";
import { Deduplicable } from "./stages-aggregate";
import {
  IndexColumns,
  type IndexedMember,
  LiftInto,
  SetProjection,
} from "./relation";
import { AbsorbOrder, type RelationFlag } from "./render";
import { SubStreamProvider } from "./sub-stream";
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
  prepared.groupBy.push(...(lift ? leaves : leaves.map(term)));
  const joins: Sql[] = [];
  const mapped = context.mappingGroup(value, () =>
    DecodeFunction(mapper, context, [
      SubStreamProvider(prepared, value, joins, context),
      value,
    ]),
  );
  prepared.joins.push(...joins);
  const grouped = SetProjection(
    prepared,
    RequireOperand(mapped, stage, FIRST_OPERAND),
  );
  grouped.aggregated = true;
  return grouped;
};

export const GROUP_STAGES: PipelineStageMap = {
  group: GroupStage,
};
