import { randomUUID } from "node:crypto";
import type { QueryStage } from "@antelopejs/interface-database/common";
import { DuplicateKeyError } from "@antelopejs/interface-database";

import type { Dialect } from "../../dialect";
import type {
  ConflictSyntax,
  InsertParts,
  OrderedUpdate,
} from "../../dialect/write-types";
import {
  Bind,
  ReadsTable,
  type Sql,
  ident,
  int,
  join,
  sql,
} from "../../statement";
import { TableReference } from "../../dialect/names";
import type { TableOrigin } from "./relation";
import type { DecodingContext } from "./context";
import { type Compiled, QualifiedColumn, TextParam } from "./sql";
import { DeclaredColumns, PhysicalOrder, type TableModel } from "./fields";
import { EXTRA_COLUMN, ID_COLUMN, INSTANCE_COLUMN, OptionsOf } from "./utils";
import {
  ID_AS_KEY,
  MembersByColumn,
  NULL_VALUE,
  NoIdSupplied,
  type OverflowMembers,
  type PayloadOptions,
  SplitPayload,
} from "./payload";
import {
  Assignment,
  ExistingExtra,
  IDENTITY,
  InsertedDocuments,
  KeyedWrite,
  MergeExtra,
  RequireInstance,
  WRITE_ALIAS,
  type WriteCompiler,
  WriteTable,
} from "./writes-shared";
import type { DocumentView } from "./member";
import { NullJson } from "./value";
import { Assert, IsString } from "./guards";
import { LockedRows } from "./render";

const INSERTED: PayloadOptions = { id: ID_AS_KEY };
/** An `update` of a taken key writes a field set to `undefined` as null, as MongoDB stores it. */
const MERGED: PayloadOptions = { ...INSERTED, undefinedIsNull: true };
const COMMA = sql`, `;

/**
 * What an existing row does with the document that named its key. The two modes differ in which
 * columns the row's `UPDATE` names and in whether the overflow document is merged or replaced.
 */
type ConflictMode = "update" | "replace";

const CONFLICT_MODES: readonly ConflictMode[] = ["update", "replace"];

function IsConflictMode(mode: unknown): mode is ConflictMode {
  return CONFLICT_MODES.some((known) => known === mode);
}

function ConflictModeOf(stage: QueryStage): ConflictMode | undefined {
  const conflict: unknown = OptionsOf(stage)?.conflict;
  if (conflict === undefined || conflict === null) {
    return undefined;
  }
  Assert(
    IsConflictMode(conflict),
    () =>
      `The '${stage.stage}' stage takes a conflict mode of ${CONFLICT_MODES.join(" or ")}, received ${JSON.stringify(conflict)}`,
  );
  return conflict;
}

interface InsertRow {
  id: string;
  key: Compiled;
  values: Map<string, Compiled>;
  extra?: OverflowMembers;
}

/** The key a document supplies, if it supplies one at all; `insert` answers the id it wrote. */
function SuppliedId(document: DocumentView): string | undefined {
  const supplied = document.own(ID_COLUMN);
  if (supplied === undefined || NoIdSupplied(supplied)) {
    return undefined;
  }
  Assert(
    supplied.kind === "text",
    () =>
      `An inserted document's '${ID_COLUMN}' must be a string, received ${supplied.kind}`,
  );
  return supplied.value;
}

/** One document, compiled into the pieces a row is assembled from, keyed by a known id. */
function InsertRowOf(
  document: DocumentView,
  model: TableModel,
  context: DecodingContext,
  options: PayloadOptions,
): InsertRow {
  const supplied = SuppliedId(document);
  const id = supplied ?? randomUUID();
  const split = SplitPayload(document, model, context, options);
  const values = MembersByColumn(split);
  const key = values.get(ID_COLUMN) ?? TextParam(context.dialect, id);
  values.delete(ID_COLUMN);
  return { id, key, values, extra: split.extra };
}

/** The declared columns some row of the batch writes, in the order the table declares them. */
function BatchColumns(model: TableModel, rows: readonly InsertRow[]): string[] {
  return DeclaredColumns(model).filter((column) =>
    rows.some((row) => row.values.has(column)),
  );
}

/** Everything one batch's statements share, whichever rows each of them writes. */
interface InsertPlan {
  dialect: Dialect;
  origin: TableOrigin;
  instance: Sql;
}

/**
 * One row's values, naming the batch's columns rather than its own, since widths must match. The
 * overflow column is `NOT NULL`, so a row with no undeclared keys writes an empty document.
 */
function RowValues(
  plan: InsertPlan,
  row: InsertRow,
  columns: readonly string[],
): Sql[] {
  const declared = columns.map(
    (column) => row.values.get(column)?.sql ?? NULL_VALUE,
  );
  return PhysicalOrder(
    row.key.sql,
    plan.instance,
    declared,
    row.extra?.document.sql ?? plan.dialect.sql.json.emptyObject,
  );
}

/** One `INSERT` of the rows given, naming the declared `columns`. */
function InsertInto(
  plan: InsertPlan,
  rows: readonly InsertRow[],
  columns: string[],
  settled?: Pick<InsertParts, "alias" | "taken">,
): Sql {
  return plan.dialect.sql.writes.insert({
    table: TableReference(plan.origin.plan),
    columns: PhysicalOrder(ID_COLUMN, INSTANCE_COLUMN, columns, EXTRA_COLUMN),
    rows: rows.map((row) => RowValues(plan, row, columns)),
    ...settled,
  });
}

/** One `INSERT` of the rows given, naming exactly the columns those rows write. */
function InsertStatement(plan: InsertPlan, rows: readonly InsertRow[]): Sql {
  return InsertInto(plan, rows, BatchColumns(plan.origin.model, rows));
}

/**
 * The rows of a batch in the groups one statement each can write: a merge names the columns its
 * rows wrote, so rows that wrote different ones cannot share a column list.
 */
function ConflictGroups(
  model: TableModel,
  rows: readonly InsertRow[],
  mode: ConflictMode,
): (readonly InsertRow[])[] {
  if (mode === "replace") {
    return [rows];
  }
  const groups = new Map<string, InsertRow[]>();
  for (const row of rows) {
    const written = JSON.stringify(BatchColumns(model, [row]));
    const group = groups.get(written);
    if (group) {
      group.push(row);
    } else {
      groups.set(written, [row]);
    }
  }
  return [...groups.values()];
}

/** The insert of one such group, which merges into or replaces the rows whose key is taken. */
function ConflictInsert(
  plan: InsertPlan,
  rows: readonly InsertRow[],
  mode: ConflictMode,
  { incoming, merged }: ConflictSyntax,
): Sql {
  const { dialect, origin } = plan;
  const replaces = mode === "replace";
  const columns = replaces
    ? DeclaredColumns(origin.model)
    : BatchColumns(origin.model, rows);
  const extra = incoming(EXTRA_COLUMN);
  const set = [
    ...columns.map((column) => Assignment(dialect, column, incoming(column))),
    Assignment(
      dialect,
      EXTRA_COLUMN,
      replaces ? extra : merged(ExistingExtra(dialect), extra),
    ),
  ];
  return InsertInto(plan, rows, columns, {
    alias: WRITE_ALIAS,
    taken: { key: IDENTITY, set: join(set, COMMA) },
  });
}

/**
 * Refuses a batch naming one key twice under a conflict mode, before any statement runs: which of
 * the two documents the row would end up holding is not something a caller can mean. Two ids are one
 * key where the engine takes them for equal.
 */
function AssertDistinctIds(rows: readonly InsertRow[], dialect: Dialect): void {
  const { ignoresEndSpaces } = dialect.names;
  const seen = new Set<string>();
  for (const { id } of rows) {
    const key = ignoresEndSpaces ? id.replace(/ +$/, "") : id;
    if (seen.has(key)) {
      throw new DuplicateKeyError(ID_COLUMN, [ID_COLUMN]);
    }
    seen.add(key);
  }
}

/** Reads which of the batch's keys exist in the instance, and holds them until the transaction ends. */
function LockStatement(plan: InsertPlan, rows: readonly InsertRow[]): Sql {
  const id = QualifiedColumn(WRITE_ALIAS, ID_COLUMN);
  const instance = QualifiedColumn(WRITE_ALIAS, INSTANCE_COLUMN);
  const keys = join(
    rows.map((row) => row.key.sql),
    COMMA,
  );
  return LockedRows(
    plan.dialect,
    sql`${id} AS ${ident(ID_COLUMN)}`,
    WriteTable(plan.origin),
    sql`${instance} = ${plan.instance} AND ${id} IN (${keys})`,
  );
}

/** A row whose key is taken, and what it takes in each column its document writes. */
interface TakenRow {
  row: InsertRow;
  values: ReadonlyMap<string, Sql>;
}

/**
 * What an existing row takes. `update` names the columns the document wrote and merges its undeclared
 * keys into the row's own; `replace` names every declared column, NULL where the document is silent,
 * and writes the overflow document whole.
 */
function TakenRowOf(
  { dialect, origin }: InsertPlan,
  row: InsertRow,
  mode: ConflictMode,
): TakenRow {
  const replaces = mode === "replace";
  const columns = replaces
    ? DeclaredColumns(origin.model)
    : BatchColumns(origin.model, [row]);
  const values = new Map(
    columns.map((column) => [
      column,
      row.values.get(column)?.sql ?? NULL_VALUE,
    ]),
  );
  const extra = replaces
    ? (row.extra?.document.sql ?? dialect.sql.json.emptyObject)
    : MergeExtra(dialect, row.extra);
  return { row, values: values.set(EXTRA_COLUMN, extra) };
}

const WRITTEN_ID = QualifiedColumn(WRITE_ALIAS, ID_COLUMN);

/** The one row's update, by its key alone. */
function UpdateAlone(plan: InsertPlan, { row, values }: TakenRow): Sql {
  const instance = QualifiedColumn(WRITE_ALIAS, INSTANCE_COLUMN);
  const assignments = [...values].map(([column, value]) =>
    Assignment(plan.dialect, column, value),
  );
  return plan.dialect.sql.writes.updateRows(
    KeyedWrite(
      plan.origin,
      sql`${instance} = ${plan.instance} AND ${WRITTEN_ID} = ${row.key.sql}`,
    ),
    join(assignments, COMMA),
  );
}

/** One choice of a `CASE` over the key of the row an update is at. */
function When({ row }: TakenRow, value: Sql): Sql {
  return sql` WHEN ${row.key.sql} THEN ${value}`;
}

/**
 * One update that gives each row what {@link UpdateAlone} would, in input order: the row that changes
 * first decides whether its old value of a unique index is free for the next.
 */
function UpdateTogether(
  plan: InsertPlan,
  ordered: OrderedUpdate,
  rows: readonly TakenRow[],
): Sql {
  const instance = QualifiedColumn(WRITE_ALIAS, INSTANCE_COLUMN);
  const columns = [...DeclaredColumns(plan.origin.model), EXTRA_COLUMN];
  const assignments = columns.flatMap((column) => {
    const choices = rows.flatMap((taken) => {
      const value = taken.values.get(column);
      return value ? [When(taken, value)] : [];
    });
    const stored = QualifiedColumn(WRITE_ALIAS, column);
    const value = sql`CASE ${WRITTEN_ID}${join(choices, sql``)} ELSE ${stored} END`;
    return choices.length > 0 ? [Assignment(plan.dialect, column, value)] : [];
  });
  const keys = join(
    rows.map(({ row }) => row.key.sql),
    COMMA,
  );
  const places = rows.map((taken, place) => When(taken, int(place)));
  return ordered.update(
    KeyedWrite(
      plan.origin,
      sql`${instance} = ${plan.instance} AND ${WRITTEN_ID} IN (${keys})`,
    ),
    join(assignments, COMMA),
    sql`CASE ${WRITTEN_ID}${join(places, sql``)} END`,
  );
}

const NUMBER_BYTES = 8;

/** The bytes of a statement's text and of its values. */
function BytesOf(statement: Sql, dialect: Dialect): number {
  const { sql: text, args } = Bind(statement, dialect.spelling);
  const bytes = args.map((value) =>
    IsString(value) ? Buffer.byteLength(value) : NUMBER_BYTES,
  );
  return bytes.reduce((sum, one) => sum + one, Buffer.byteLength(text));
}

/**
 * The updates of the rows whose key is taken, as few as the engine's limits allow. A document that
 * queries a table is written alone, since the servers differ in whether a query sees the rows its own
 * statement has changed.
 */
function UpdateStatements(plan: InsertPlan, rows: readonly TakenRow[]): Sql[] {
  const { ordered } = plan.dialect.sql.writes;
  if (!ordered || rows.length < 2) {
    return rows.map((taken) => UpdateAlone(plan, taken));
  }
  const statements: Sql[] = [];
  let run: TakenRow[] = [];
  let bytes = 0;
  const flush = () => {
    statements.push(
      ...(run.length > 1
        ? [UpdateTogether(plan, ordered, run)]
        : run.map((taken) => UpdateAlone(plan, taken))),
    );
    run = [];
    bytes = 0;
  };
  for (const taken of rows) {
    const written = join([...taken.values.values()], COMMA);
    const queries = ReadsTable(written);
    const cost =
      BytesOf(written, plan.dialect) +
      (taken.values.size + 2) * BytesOf(When(taken, sql``), plan.dialect);
    const isFull =
      run.length === ordered.most.rows || bytes + cost > ordered.most.bytes;
    if (queries || isFull) {
      flush();
    }
    run.push(taken);
    bytes += cost;
    if (queries) {
      flush();
    }
  }
  flush();
  return statements;
}

/** The order a batch settles its taken keys in, so that two batches of the same keys queue instead of deadlocking. */
function ByKey(left: InsertRow, right: InsertRow): number {
  return left.id < right.id ? -1 : 1;
}

/**
 * Writes new rows, and answers their keys in input order. Every key is known before a statement
 * runs, supplied or generated, so nothing is read back.
 *
 * Only the primary key is a conflict target. Where the engine's insert can settle a taken key by
 * itself, a batch with a conflict mode is one statement. Elsewhere it becomes a select-then-write
 * transaction: the keys that exist are locked and updated together, and the rest are inserted.
 */
export const InsertWrite: WriteCompiler = (target, stage, context) => {
  const instance = RequireInstance(target, stage);
  const documents = InsertedDocuments(stage);
  if (documents.length === 0) {
    return { kind: "insert", ids: [], statements: [], sets: [] };
  }
  const sets = target.origin.plan.columns.map((column) => column.name);
  const plan: InsertPlan = {
    dialect: context.dialect,
    origin: target.origin,
    instance: instance.sql,
  };
  const mode = ConflictModeOf(stage);
  const compile = (options: PayloadOptions) =>
    documents.map((document) =>
      InsertRowOf(document, target.origin.model, context, options),
    );
  const rows =
    mode === "update"
      ? context.withUndefinedAs(NullJson(context.dialect), () =>
          compile(MERGED),
        )
      : compile(INSERTED);
  const ids = rows.map((row) => row.id);
  if (!mode) {
    return {
      kind: "insert",
      ids,
      statements: [InsertStatement(plan, rows)],
      sets,
    };
  }
  AssertDistinctIds(rows, context.dialect);
  const { conflict } = context.dialect.sql.writes;
  if (conflict) {
    const statements = ConflictGroups(
      target.origin.model,
      [...rows].sort(ByKey),
      mode,
    ).map((group) => ConflictInsert(plan, group, mode, conflict));
    return {
      kind: "insert",
      ids,
      statements: conflict.together(statements),
      settles: true,
      sets,
    };
  }
  return {
    kind: "upsert",
    ids,
    sets,
    lock: LockStatement(plan, rows),
    write: (existing) => {
      const missing = rows.filter((row) => !existing.has(row.id));
      const updates = UpdateStatements(
        plan,
        rows
          .filter((row) => existing.has(row.id))
          .map((row) => TakenRowOf(plan, row, mode)),
      );
      return missing.length === 0
        ? updates
        : [...updates, InsertStatement(plan, missing)];
    },
  };
};
