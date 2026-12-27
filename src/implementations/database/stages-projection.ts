import { ident, sql } from "../../statement";
import { AsJson } from "./readings";
import { WithDefault } from "./coerce";
import { JsonOf, OPAQUE, KeyTypesOf, type SqlType } from "./types";
import { DecodeFunction, NullJson, RecordedLambda } from "./value";
import type { PipelineStage, PipelineStageMap } from "./pipeline";
import type { Dialect } from "../../dialect";
import {
  BuildDocument,
  type DocumentMember,
  type RowSource,
} from "./row-source";
import {
  DecodeOperand,
  FIRST_OPERAND,
  FieldNames,
  FieldOf,
  RequireOperand,
  SECOND_OPERAND,
} from "./stage";
import type { QueryStage } from "@antelopejs/interface-database/common";

import {
  Anchored,
  CurrentValue,
  OUTPUT_COLUMN,
  type Relation,
  RowAnchor,
  SetPlainProjection,
  SetProjection,
  ValueRelation,
} from "./relation";
import { MergedAhead } from "./paging";
import { RowValueOf } from "./render";
import { HasFlag, type RelationFlag } from "./relation-flags";
import type { Compiled } from "./sql";
import type { DecodingContext, OuterRowRead } from "./context";
import { RowsReadBy } from "./row-window";
import { Prepare } from "./wrap";

/**
 * Every projection stage is blocked by a pending projection and by nothing else: inlining one into
 * the next would square the text, and these reshape rows without selecting them.
 */
const PROJECTION_BLOCKERS: readonly RelationFlag[] = ["projection"];

/**
 * A single row's value that is SQL NULL where the row is not there, over a row that always is, so that
 * a default stands for both. Any other relation is returned as it is.
 */
function RowOrNull(relation: Relation, context: DecodingContext): Relation {
  const { dialect, single, alwaysAnswers } = relation;
  if (!single || alwaysAnswers) {
    return relation;
  }
  const value = RowValueOf(relation);
  const row = ValueRelation(
    dialect,
    sql`(SELECT 1 AS ${ident(OUTPUT_COLUMN)})`,
    context.nextAlias(),
    value.type,
  );
  row.single = true;
  row.alwaysAnswers = true;
  return SetProjection(
    row,
    context.readsOuterRow ? Anchored(dialect, RowAnchor(row), value) : value,
  );
}

const KeyStage: PipelineStage = (relation, stage, context, later) => {
  const prepared = Prepare(relation, PROJECTION_BLOCKERS, context, later);
  const field = SetProjection(
    prepared,
    FieldOf(prepared.source, stage, context),
  );
  const mayMiss = field.single && !field.alwaysAnswers;
  const def = mayMiss
    ? DecodeOperand(stage, SECOND_OPERAND, context)
    : undefined;
  if (!def) {
    return field;
  }
  const read = RowOrNull(field, context);
  return SetProjection(
    read,
    WithDefault(context.dialect, CurrentValue(read), def),
  );
};

const DefaultStage: PipelineStage = (relation, stage, context, later) => {
  const prepared = RowOrNull(
    Prepare(relation, PROJECTION_BLOCKERS, context, later),
    context,
  );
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

/** What the mapper makes of each row, its parameter bound to `source` over the rows {@link MappedRows} answers. */
function MappedValue(
  prepared: Relation,
  source: RowSource,
  stage: QueryStage,
  context: DecodingContext,
  later: readonly QueryStage[],
): OuterRowRead<Compiled | undefined> {
  const rows = MappedRows(prepared, later, context.readsOuterRow);
  const windowed =
    prepared.orderBy.length > 0 ||
    [prepared, rows].some(
      (each) => each?.limit !== undefined || (each?.offset ?? 0) > 0,
    );
  return context.readingOuterRow(() =>
    context.mappingRows(windowed, () =>
      DecodeFunction(
        RecordedLambda(stage, FIRST_OPERAND),
        context,
        [source],
        rows,
      ),
    ),
  );
}

/**
 * Applies the mapper to each row, binding the relation's own source as its parameter, which keeps
 * `map(d => d.key("name"))` a bare column.
 */
const MapStage: PipelineStage = (relation, stage, context, later) => {
  const ahead = MergedAhead(relation, context, later, (source) =>
    MappedValue(relation, source, stage, context, later),
  );
  const prepared = ahead
    ? relation
    : Prepare(relation, PROJECTION_BLOCKERS, context, later);
  const { value: body, readsOuterRow } =
    ahead ?? MappedValue(prepared, prepared.source, stage, context, later);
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

/** A document of the named fields alone, read from `source`. */
function Picked(
  dialect: Dialect,
  source: RowSource,
  names: readonly string[],
): Compiled {
  const members = names.map((name): DocumentMember => ({
    name,
    ...source.field(name),
  }));
  return BuildDocument(dialect, members);
}

/** `_id` is present only if it was asked for. */
const PluckStage: PipelineStage = (relation, stage, context, later) => {
  const prepared = Prepare(relation, PROJECTION_BLOCKERS, context, later);
  const { source } = prepared;
  const picked = FieldNames(stage);
  return SetPlainProjection(prepared, Picked(context.dialect, source, picked), {
    source,
    picked,
    removed: [],
  });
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

/** A value already built, less the members `removed` names. */
function Cut(
  dialect: Dialect,
  value: Compiled,
  removed: readonly string[],
  alias: string,
): Compiled {
  return {
    sql: dialect.sql.json.without(AsJson(dialect, value).sql, removed, alias),
    type: RemainingType(value.type, removed),
  };
}

/** The pending flags under which a `without` cannot join the plain projection before it. */
const APART_FROM_WITHOUT: readonly RelationFlag[] = ["distinct", "aggregated"];

/**
 * A `without` behind a `pluck` or another `without` selects from their source in one projection, so
 * the source's columns stay in reach of a later stage.
 */
const WithoutStage: PipelineStage = (relation, stage, context, later) => {
  const { dialect } = context;
  const plain = HasFlag(relation, APART_FROM_WITHOUT)
    ? undefined
    : relation.plain;
  const prepared = plain
    ? relation
    : Prepare(relation, PROJECTION_BLOCKERS, context, later);
  const source = plain?.source ?? prepared.source;
  const names = FieldNames(stage);
  const removed = [...(plain?.removed ?? []), ...names];
  const picked = plain?.picked?.filter((name) => !names.includes(name));
  if (picked) {
    return SetPlainProjection(prepared, Picked(dialect, source, picked), {
      source,
      picked,
      removed,
    });
  }
  const kept =
    source.toJsonWithout?.(removed) ??
    Cut(
      dialect,
      plain ? source.toJson() : CurrentValue(prepared),
      removed,
      context.nextAlias(),
    );
  return SetPlainProjection(prepared, kept, { source, removed });
};

/** The stages that reshape what each row yields, moving the relation into value mode. */
export const PROJECTION_STAGES: PipelineStageMap = {
  key: KeyStage,
  default: DefaultStage,
  map: MapStage,
  pluck: PluckStage,
  without: WithoutStage,
};
