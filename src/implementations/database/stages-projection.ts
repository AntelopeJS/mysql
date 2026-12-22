import { sql } from "../../statement";
import type { Dialect } from "../../dialect";
import { AsJson } from "./readings";
import { WithDefault } from "./coerce";
import type { Compiled } from "./sql";
import { JsonOf, OPAQUE, KeyTypesOf, type SqlType } from "./types";
import { DecodeFunction, NullJson, RecordedLambda } from "./value";
import type { PipelineStage, PipelineStageMap } from "./pipeline";
import { BuildDocument, type DocumentMember } from "./row-source";
import {
  DecodeOperand,
  FIRST_OPERAND,
  FieldNames,
  FieldOf,
  RequireOperand,
} from "./stage";
import type { QueryStage } from "@antelopejs/interface-database/common";

import {
  Anchored,
  CurrentValue,
  type Relation,
  RowAnchor,
  SetPlainProjection,
  SetProjection,
} from "./relation";
import type { RelationFlag } from "./render";
import { RowsReadBy } from "./row-window";
import { Prepare } from "./wrap";

/**
 * Every projection stage is blocked by a pending projection and by nothing else: inlining one into
 * the next would square the text, and these reshape rows without selecting them.
 */
const PROJECTION_BLOCKERS: readonly RelationFlag[] = ["projection"];

const KeyStage: PipelineStage = (relation, stage, context, later) => {
  const prepared = Prepare(relation, PROJECTION_BLOCKERS, context, later);
  return SetProjection(prepared, FieldOf(prepared.source, stage, context));
};

const DefaultStage: PipelineStage = (relation, stage, context, later) => {
  const prepared = Prepare(relation, PROJECTION_BLOCKERS, context, later);
  const def =
    DecodeOperand(stage, FIRST_OPERAND, context) ?? NullJson(context.dialect);
  return SetProjection(
    prepared,
    WithDefault(context.dialect, CurrentValue(prepared), def),
  );
};

/**
 * The rows the mapper runs on: the relation, within the rows {@link RowsReadBy} the later stages.
 * None where those are unknown, and none for bounded rows that read the row of a query outside,
 * which MariaDB reads only through a derived table that cannot read it.
 */
function MappedRows(
  relation: Relation,
  later: readonly QueryStage[],
  readsOuterRow: boolean,
): Relation | undefined {
  const window = RowsReadBy(later, {
    offset: relation.offset ?? 0,
    limit: relation.limit,
  });
  if (!window) {
    return undefined;
  }
  const bounded = window.offset > 0 || window.limit !== undefined;
  if (bounded && readsOuterRow) {
    return undefined;
  }
  return {
    ...relation,
    offset: window.offset > 0 ? window.offset : undefined,
    limit: window.limit,
  };
}

/**
 * Applies the mapper to each row, binding the relation's own source as its parameter, which keeps
 * `map(d => d.key("name"))` a bare column. The parameter ranges over the rows {@link MappedRows}
 * answers.
 */
const MapStage: PipelineStage = (relation, stage, context, later) => {
  const prepared = Prepare(relation, PROJECTION_BLOCKERS, context, later);
  const rows = MappedRows(prepared, later, context.readsOuterRow);
  const windowed =
    prepared.orderBy.length > 0 ||
    [prepared, rows].some(
      (each) => each?.limit !== undefined || (each?.offset ?? 0) > 0,
    );
  const { value: body, readsOuterRow } = context.readingOuterRow(() =>
    context.mappingRows(windowed, () =>
      DecodeFunction(
        RecordedLambda(stage, FIRST_OPERAND),
        context,
        [prepared.source],
        rows,
      ),
    ),
  );
  const value = RequireOperand(body, stage, FIRST_OPERAND);
  if (readsOuterRow) {
    return SetProjection(
      prepared,
      Anchored(context.dialect, RowAnchor(prepared), value),
    );
  }
  const mapped = SetProjection(prepared, value);
  mapped.mappedRecord = value.parts?.names ? value : undefined;
  return mapped;
};

/** Builds a document from the named fields alone; `_id` is present only if it was asked for. */
const PluckStage: PipelineStage = (relation, stage, context, later) => {
  const prepared = Prepare(relation, PROJECTION_BLOCKERS, context, later);
  const source = prepared.source;
  const members = FieldNames(stage).map((name): DocumentMember => ({
    name,
    ...source.field(name),
  }));
  return SetPlainProjection(
    prepared,
    BuildDocument(context.dialect, members),
    source,
  );
};

function RemainingType(type: SqlType, removed: readonly string[]): SqlType {
  const keyTypes = KeyTypesOf(type);
  if (!keyTypes) {
    return OPAQUE;
  }
  const kept = Object.entries(keyTypes).filter(
    ([name]) => !removed.includes(name),
  );
  return JsonOf(Object.fromEntries(kept));
}

/** Removes the named keys from a value of a kind the engine removes from; any other reads as NULL. */
function Remaining(
  dialect: Dialect,
  value: Compiled,
  removed: readonly string[],
): Compiled {
  const json = dialect.sql.json;
  const document = AsJson(dialect, value).sql;
  return {
    sql: sql`(CASE WHEN ${json.is(document, json.removesFrom)} THEN ${json.removeKeys(document, removed)} END)`,
    type: RemainingType(value.type, removed),
  };
}

const WithoutStage: PipelineStage = (relation, stage, context, later) => {
  const prepared = Prepare(relation, PROJECTION_BLOCKERS, context, later);
  return SetProjection(
    prepared,
    Remaining(context.dialect, CurrentValue(prepared), FieldNames(stage)),
  );
};

/** The stages that reshape what each row yields, moving the relation into value mode. */
export const PROJECTION_STAGES: PipelineStageMap = {
  key: KeyStage,
  default: DefaultStage,
  map: MapStage,
  pluck: PluckStage,
  without: WithoutStage,
};
