import {
  IsQueryStage,
  type QueryStage,
  UpdatesByFunction,
} from "@antelopejs/interface-database/common";

import type { Dialect } from "../../dialect";
import type { TargetedRows } from "../../dialect/write-types";
import { type Sql, join, sql } from "../../statement";
import { AsJson } from "./readings";
import { SameOrAbsent } from "./json";
import { FIRST_OPERAND } from "./stage";
import { JsonRowSource } from "./row-source";
import { IsJsonBacked, JsonOf, type KeyTypes } from "./types";
import type { DecodingContext } from "./context";
import { Render } from "./render";
import { EXTRA_COLUMN, ID_COLUMN, INSTANCE_COLUMN } from "./utils";
import { type Compiled, QualifiedColumn } from "./sql";
import { DeclaredColumns, DocumentKeys, type TableModel } from "./fields";
import { FreeNames } from "./grouped";
import {
  DecodeValue,
  FUNCTION_BODY,
  NullJson,
  type RecordedFunction,
  WithBoundArguments,
} from "./value";
import {
  ID_AS_ASSERTION,
  MembersByColumn,
  NULL_VALUE,
  type PayloadOptions,
  type PayloadSplit,
  SplitPayload,
} from "./payload";
import {
  Assignment,
  ExistingExtra,
  IDENTITY,
  MergeExtra,
  RequireInstance,
  SelectionOf,
  WRITE_ALIAS,
  type WriteCompiler,
  WriteRowSource,
  type WriteStatement,
  WriteTable,
  type WriteTarget,
  type WrittenColumn,
} from "./writes-shared";
import { ClassifyMember, type DocumentView, StageOperand } from "./member";
import { Assert } from "./guards";

/** Neither `update` nor `replace` is keyed by its payload: an `_id` it names states a target. */
const CHANGED: PayloadOptions = { id: ID_AS_ASSERTION };

const COMMA = sql`, `;
const OR = sql` OR `;

/** The rows the read pipeline found, matched by identity to those of the table it read. */
function RowsOf(target: WriteTarget, readAlias: string): TargetedRows {
  return {
    table: WriteTable(target.origin),
    alias: WRITE_ALIAS,
    read: Render(target.relation),
    readAlias,
    on: IDENTITY.map((column) => ({
      written: QualifiedColumn(WRITE_ALIAS, column),
      selected: QualifiedColumn(readAlias, column),
      ...(column === INSTANCE_COLUMN && { shared: true }),
    })),
    selection: SelectionOf(target.relation),
  };
}

/** The statement that writes `rows`, and what builds the one it runs as again where the engine has writers take turns. */
function InTurn(
  target: WriteTarget,
  rows: TargetedRows,
  write: (rows: TargetedRows) => Sql,
): { readonly statement: Sql; readonly again?: () => Sql } {
  const { turns } = target.relation.dialect.sql.writes;
  return turns === undefined || target.relation.single
    ? { statement: write(rows) }
    : {
        statement: turns.first(rows, write),
        again: () => turns.again(rows, write),
      };
}

/**
 * What one payload sets, in the columns `sets` names, and the predicates it implies: the row
 * identity the payload asserted if it named one, and `modified` — absent for the one payload
 * stating no column-by-column values.
 */
interface ChangedColumns {
  /** The rows to update, where the change computes a column of its own beside them. */
  rows?: TargetedRows;
  set: Sql;
  sets: string[];
  modified?: Sql;
  identity?: Compiled;
}

/**
 * The rows this write would actually change, which is the count the contract says it answers: a
 * null-safe inequality per column, since a NULL on either side is an ordinary value here.
 */
function ModifiedRows(dialect: Dialect, written: WrittenColumn[]): Sql {
  const tests = written.map((one) => sql`NOT ${Unchanged(dialect, one)}`);
  return sql`(${join(tests, OR)})`;
}

/** Whether the targeted row already holds what the write gives one of its columns. */
function Unchanged(
  dialect: Dialect,
  { column, value, type }: WrittenColumn,
): Sql {
  const stored = QualifiedColumn(WRITE_ALIAS, column);
  const { unchanged } = dialect.sql.json;
  if (!type) {
    return dialect.sql.rows.nullSafeEqual(stored, value);
  }
  if (unchanged && IsJsonBacked(type)) {
    return unchanged(stored, value);
  }
  return SameOrAbsent(dialect, { sql: stored, type }, { sql: value, type });
}

function ChangedFrom(
  dialect: Dialect,
  written: WrittenColumn[],
  identity: Compiled | undefined,
): ChangedColumns {
  return {
    set: join(
      written.map((one) => Assignment(dialect, one.column, one.value)),
      COMMA,
    ),
    sets: written.map((one) => one.column),
    modified: ModifiedRows(dialect, written),
    identity,
  };
}

/** Refuses a payload that asserts a key over a selection the write did not address by one. */
function RequireAddressedRow(
  target: WriteTarget,
  stage: QueryStage,
  identity: Compiled | undefined,
): void {
  Assert(
    target.relation.single || !identity,
    () =>
      `The '${stage.stage}' stage was given a payload naming '${ID_COLUMN}' over a selection of many rows: address the row with get(${ID_COLUMN}) first, or leave '${ID_COLUMN}' out of the payload`,
  );
}

/**
 * The statement `update` and `replace` compile to, given the columns each built for itself. An
 * asserted `_id` narrows the rows rather than renaming one, so a foreign key answers 0.
 */
function UpdateStatement(
  target: WriteTarget,
  stage: QueryStage,
  changed: ChangedColumns,
  rows: TargetedRows,
): WriteStatement {
  RequireAddressedRow(target, stage, changed.identity);
  const where: Sql[] = [];
  if (changed.identity) {
    const key = QualifiedColumn(WRITE_ALIAS, ID_COLUMN);
    where.push(sql`(${key} = ${changed.identity.sql})`);
  }
  if (changed.modified) {
    where.push(changed.modified);
  }
  const { writes } = target.relation.dialect.sql;
  return {
    kind: "count",
    ...InTurn(target, changed.rows ?? rows, (inTurn) =>
      writes.update(inTurn, { set: changed.set, where }),
    ),
    sets: changed.sets,
  };
}

function ChangedDocument(stage: QueryStage): DocumentView {
  const { document, kind } = ClassifyMember(StageOperand(stage, FIRST_OPERAND));
  Assert(
    document,
    () => `The '${stage.stage}' stage takes a document, received ${kind}`,
  );
  return document;
}

function ChangedPayload(
  document: DocumentView,
  target: WriteTarget,
  context: DecodingContext,
): PayloadSplit {
  return SplitPayload(document, target.origin.model, context, CHANGED);
}

/** What the overflow column becomes: the row's own with the written keys set and the removed ones gone. */
function UpdatedExtra(dialect: Dialect, split: PayloadSplit): Sql | undefined {
  if (!split.extra && split.removed.length === 0) {
    return undefined;
  }
  const merged = split.extra
    ? MergeExtra(dialect, split.extra)
    : ExistingExtra(dialect);
  return dialect.sql.json.removeKeys(merged, split.removed);
}

/**
 * The assignments one `update` payload makes, and the refusal of a payload that makes none: an
 * empty `SET` list is a syntax error, so an empty payload — `_id` alone included — is refused.
 */
function UpdatedColumns(
  dialect: Dialect,
  split: PayloadSplit,
  stage: QueryStage,
): WrittenColumn[] {
  const written: WrittenColumn[] = split.members.map((member) => ({
    column: member.column,
    value: member.value.sql,
    type: member.value.type,
  }));
  for (const column of split.cleared) {
    written.push({ column, value: NULL_VALUE });
  }
  const extra = UpdatedExtra(dialect, split);
  if (extra) {
    written.push({ column: EXTRA_COLUMN, value: extra });
  }
  Assert(
    written.length > 0,
    () =>
      `The '${stage.stage}' stage was given a payload with nothing to write: name a field to set, or set one to undefined to remove it`,
  );
  return written;
}

function ChangedColumnsOf(
  dialect: Dialect,
  split: PayloadSplit,
  stage: QueryStage,
): ChangedColumns {
  return ChangedFrom(
    dialect,
    UpdatedColumns(dialect, split, stage),
    split.identity,
  );
}

/**
 * The assignments one `replace` payload makes, which are every column the table has: a column the
 * payload is silent about is set to NULL, and the overflow document is assigned outright.
 */
function ReplacedColumns(
  dialect: Dialect,
  split: PayloadSplit,
  model: TableModel,
): WrittenColumn[] {
  const supplied = MembersByColumn(split);
  const written: WrittenColumn[] = DeclaredColumns(model).map((column) => ({
    column,
    value: supplied.get(column)?.sql ?? NULL_VALUE,
    type: supplied.get(column)?.type,
  }));
  written.push({
    column: EXTRA_COLUMN,
    value: split.extra?.document.sql ?? dialect.sql.json.emptyObject,
  });
  return written;
}

/** The types a mapper's document carries, keyed the way the document is: by field name. */
function MappedKeyTypes(model: TableModel): KeyTypes {
  return Object.fromEntries(
    Object.entries(model.fields).map(([name, spec]) => [name, spec.type]),
  );
}

/**
 * The value each column takes from a mapper's document whose keys are not statically known. A
 * declared column reads its own member, and keeps what the row holds where the document names none:
 * a member set to null is a JSON null, never SQL NULL. The overflow column merges in the members
 * that have no column of their own. A document that is not an object names no member.
 */
function MappedValues(
  dialect: Dialect,
  model: TableModel,
  document: Sql,
  alias: string,
): Sql[] {
  const json = dialect.sql.json;
  const mapped: Compiled = {
    sql: document,
    type: JsonOf(MappedKeyTypes(model)),
  };
  const source = new JsonRowSource(dialect, mapped);
  const existing = ExistingExtra(dialect);
  const undeclared = json.removeKeys(document, DocumentKeys(model));
  return [
    ...Object.entries(model.fields).map(
      ([name, spec]) =>
        sql`(CASE WHEN ${json.member(document, name)} IS NULL THEN ${QualifiedColumn(WRITE_ALIAS, spec.column)} ELSE ${source.field(name).sql} END)`,
    ),
    sql`(CASE WHEN ${json.is(document, ["object"])} THEN ${json.shallowMerge(existing, undeclared, alias)} ELSE ${existing} END)`,
  ];
}

/**
 * The assignments a mapper makes: an object body is the payload path, anything else assigns every
 * column. Only the object body can assert an identity, and only the expression body answers rows
 * *matched* rather than changed.
 */
function MappedColumns(
  target: WriteTarget,
  stage: QueryStage,
  mapper: RecordedFunction,
  context: DecodingContext,
  rows: TargetedRows,
): ChangedColumns {
  const dialect = context.dialect;
  const { model } = target.origin;
  const { writes } = dialect.sql;
  const body = ClassifyMember(mapper.args[FUNCTION_BODY]);
  const before = writes.before === "read" ? rows.readAlias : rows.alias;
  const bindings = [WriteRowSource(dialect, target.origin, before)];
  if (body.kind === "record") {
    const split = WithBoundArguments(mapper, context, bindings, () =>
      ChangedPayload(body.document, target, context),
    );
    return ChangedColumnsOf(dialect, split, stage);
  }
  const document = WithBoundArguments(mapper, context, bindings, () =>
    context.withUndefinedAs(NullJson(dialect), () =>
      DecodeValue(body, context),
    ),
  );
  Assert(
    document,
    () =>
      `The '${stage.stage}' stage was given a mapper that returned nothing: return the document the rows become`,
  );
  const sets = [...DeclaredColumns(model), EXTRA_COLUMN];
  const [column] = FreeNames(target.origin, ["doc"]);
  const computed = {
    value: AsJson(dialect, document).sql,
    alias: context.nextAlias(),
    column,
  };
  const merge = context.nextAlias();
  const change = writes.assignments(rows, sets, computed, (held) =>
    MappedValues(dialect, model, held, merge),
  );
  return { ...change, sets };
}

/**
 * Changes the rows the read pipeline selected, one column per key the payload named. Allowed under
 * `CROSS_INSTANCE`, since `_instance` is never assigned and each row keeps its own instance.
 */
export const UpdateWrite: WriteCompiler = (target, stage, context) => {
  Assert(
    IsQueryStage(stage, "update"),
    () => `The '${stage.stage}' stage is not an update`,
  );
  const rows = RowsOf(target, context.nextAlias());
  const changed = UpdatesByFunction(stage)
    ? MappedColumns(target, stage, stage.args[FIRST_OPERAND], context, rows)
    : ChangedColumnsOf(
        context.dialect,
        ChangedPayload(ChangedDocument(stage), target, context),
        stage,
      );
  return UpdateStatement(target, stage, changed, rows);
};

/**
 * States the rows the read pipeline selected in full: every declared column and the overflow one.
 * Refused under `CROSS_INSTANCE` by name, unlike `update`, which changes only the columns named.
 */
export const ReplaceWrite: WriteCompiler = (target, stage, context) => {
  RequireInstance(target, stage);
  const rows = RowsOf(target, context.nextAlias());
  const split = ChangedPayload(ChangedDocument(stage), target, context);
  const changed = ChangedFrom(
    context.dialect,
    ReplacedColumns(context.dialect, split, target.origin.model),
    split.identity,
  );
  return UpdateStatement(target, stage, changed, rows);
};

/**
 * Removes the rows the read pipeline selected, ordering and row bounds included. Allowed under
 * `CROSS_INSTANCE`: a delete writes no column, so the rows it found are the rows it removes.
 */
export const DeleteWrite: WriteCompiler = (target, _stage, context) => {
  const rows = RowsOf(target, context.nextAlias());
  const { writes } = context.dialect.sql;
  return {
    kind: "count",
    ...InTurn(target, rows, (inTurn) =>
      writes.removeOwned ? writes.removeOwned(inTurn) : writes.remove(inTurn),
    ),
    sets: [],
  };
};
