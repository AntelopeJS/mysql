import assert from "node:assert";
import type { QueryStage } from "@antelopejs/interface-database/common";

import { Bind, type Sql, ident, join, sql } from "../../statement";
import type { DecodingContext } from "./context";
import type { ExternalRelation } from "./fields";
import { ID_COLUMN, OptionsOf } from "./utils";
import {
  type ColumnDescriptor,
  IsReadOnly,
  ReadOnlyReason,
} from "./external-types";
import {
  type AssertedKey,
  type ExternalPayload,
  KeyFieldValue,
  KeyValue,
  SplitExternalPayload,
} from "./external-payload";
import {
  AliasedTable,
  Cleared,
  type ExternalInsertRow,
  type ExternalWrite,
  ExternalOf,
  IdOfWrittenRow,
  RequireKey,
  CheckValues,
  Written,
} from "./external-write-shared";
import {
  InsertedDocuments,
  WRITE_ALIAS,
  type WriteTarget,
} from "./writes-shared";
import type { Dialect } from "../../dialect";
import type { ConflictSyntax } from "../../dialect/write-types";
import { InsertBatches } from "./external-insert-batches";
import {
  Answering,
  GENERATED_KEY,
  HeldValue,
  InsertOf,
  type InsertedColumn,
  KeyMatch,
  KeyValues,
} from "./external-insert-shared";
import { InvalidValues } from "./external-errors";
import { Assert, IsString } from "./guards";
import { LockedRows } from "./render";

const CONFLICT_MODES: readonly string[] = ["update", "replace"];
const COMMA = sql`, `;

type Conflict = "update" | "replace";

function IsConflict(value: string): value is Conflict {
  return CONFLICT_MODES.includes(value);
}

function ConflictOf(stage: QueryStage): Conflict | undefined {
  const conflict: unknown = OptionsOf(stage)?.conflict;
  if (conflict === undefined || conflict === null) {
    return undefined;
  }
  Assert(
    IsString(conflict) && IsConflict(conflict),
    () =>
      `The '${stage.stage}' stage takes a conflict mode of ${CONFLICT_MODES.join(" or ")}, received ${JSON.stringify(conflict)}`,
  );
  return conflict;
}

function ReadOnlyKey(external: ExternalRelation, asserted: AssertedKey): Error {
  return new Error(
    `Payload of '${external.schema}.${external.table}' gives key column ${asserted.descriptor.label} a value through '${asserted.claimedBy}', but it is ${ReadOnlyReason(asserted.descriptor)}, which the database fills`,
  );
}

function InsertedColumns(
  external: ExternalRelation,
  payload: ExternalPayload,
  context: DecodingContext,
): InsertedColumn[] {
  const keyed = [...payload.asserted.values()].map((asserted) => {
    if (IsReadOnly(asserted.descriptor)) {
      throw ReadOnlyKey(external, asserted);
    }
    return {
      column: asserted.descriptor.column,
      value: Written(asserted.descriptor, KeyValue(asserted, context)),
    };
  });
  const keyFields = payload.keyFields.map((claim) => ({
    column: claim.descriptor.column,
    value: Written(claim.descriptor, KeyFieldValue(claim, context)),
  }));
  const fields = payload.assignments.map((assignment) => ({
    column: assignment.descriptor.column,
    value: Written(assignment.descriptor, assignment.value),
  }));
  return [...keyed, ...keyFields, ...fields];
}

/** The key of the row just inserted: the server gives a number of its own for a 0 as for none. */
function WrittenKey(part: ColumnDescriptor, held: Sql): Sql {
  return part.identity === null || held === GENERATED_KEY
    ? held
    : sql`IF(${held} = 0, ${GENERATED_KEY}, ${held})`;
}

/**
 * The assignments an upsert's existing row takes: `update` assigns what the payload names,
 * `replace` also resets every other writable declared field. Neither touches the key or a column
 * only the database writes.
 */
function UpsertSets(
  target: WriteTarget,
  key: ColumnDescriptor[],
  columns: readonly InsertedColumn[],
  conflict: Conflict,
  { sql: { writes } }: Dialect,
): Sql[] {
  const keyColumns = new Set(key.map((part) => part.column));
  const assigned = columns.filter((column) => !keyColumns.has(column.column));
  const set = (column: string, value: Sql) =>
    writes.assignment(WRITE_ALIAS, column, value);
  const sets = assigned.map(({ column, value }) => set(column, value));
  if (conflict === "replace") {
    const named = new Set(assigned.map((column) => column.column));
    for (const spec of Object.values(target.origin.model.fields)) {
      const descriptor = spec.native;
      assert(
        descriptor,
        "An external field needs the column it was resolved to",
      );
      if (
        !named.has(descriptor.column) &&
        !keyColumns.has(descriptor.column) &&
        descriptor.identity === null &&
        !IsReadOnly(descriptor)
      ) {
        sets.push(set(descriptor.column, Cleared(descriptor)));
      }
    }
  }
  return sets;
}

/** An upsert's mode, and how its insert settles a taken key. */
interface Upsert {
  readonly conflict: Conflict;
  readonly syntax: ConflictSyntax;
}

/**
 * One document's insert that settles a taken key by itself: the existing row takes the upsert's
 * assignments, or its own key again when there is nothing to assign, so it is answered all the same.
 */
function SettledInsert(
  target: WriteTarget,
  key: ColumnDescriptor[],
  columns: readonly InsertedColumn[],
  upsert: Upsert | undefined,
  dialect: Dialect,
): Sql {
  const external = ExternalOf(target);
  const insert = InsertOf(external, [columns]);
  if (!upsert) {
    return Answering(insert, key, dialect);
  }
  const { conflict, syntax } = upsert;
  const incoming = columns.map(({ column }) => ({
    column,
    value: syntax.incoming(column),
  }));
  const sets = UpsertSets(target, key, incoming, conflict, dialect);
  if (sets.length === 0) {
    const [{ column }] = key;
    Assert(
      !IsReadOnly(key[0]),
      () => `An upsert into ${external.label} names no column to update`,
    );
    sets.push(
      dialect.sql.writes.assignment(
        WRITE_ALIAS,
        column,
        syntax.incoming(column),
      ),
    );
  }
  const taken = {
    key: key.map((part) => part.column),
    set: join(sets, COMMA),
  };
  return Answering({ ...insert, taken }, key, dialect);
}

function InsertRow(
  target: WriteTarget,
  key: ColumnDescriptor[],
  columns: readonly InsertedColumn[],
  conflict: Conflict | undefined,
  context: DecodingContext,
): ExternalInsertRow {
  const external = ExternalOf(target);
  const values = KeyValues(external, key, columns);
  const held = (part: ColumnDescriptor) => HeldValue(part, values);
  const match = KeyMatch(key, held);
  const written = KeyMatch(key, (part) => WrittenKey(part, held(part)));
  const from = AliasedTable(external);
  const id = sql`${IdOfWrittenRow(context.dialect, key)} AS ${ident(ID_COLUMN)}`;
  const readId = sql`SELECT ${id} FROM ${from} WHERE ${written}`;
  const { writes } = context.dialect.sql;
  const parts = InsertOf(external, [columns]);
  const insert = writes.insert(parts);
  const returning = writes.answersInserts
    ? Answering(parts, key, context.dialect)
    : undefined;
  const supplied = [...values.values()].every(
    (value) => value !== GENERATED_KEY,
  );
  if (!conflict || !supplied) {
    return { insert, returning, readId };
  }
  const sets = UpsertSets(target, key, columns, conflict, context.dialect);
  return {
    insert,
    returning,
    readId,
    upsert: {
      lock: LockedRows(context.dialect, id, from, match),
      update:
        sets.length === 0
          ? undefined
          : writes.updateRows(
              { table: from, alias: WRITE_ALIAS, where: match },
              join(sets, COMMA),
            ),
    },
  };
}

/** Whether a document leaves out a declared column that takes no NULL and that nothing else fills. */
function LeavesOutRequired(
  target: WriteTarget,
  columns: readonly InsertedColumn[],
): boolean {
  const named = new Set(columns.map(({ column }) => column));
  return Object.values(target.origin.model.fields).some(
    ({ native }) =>
      native?.notNull &&
      !native.hasDefault &&
      native.identity === null &&
      !IsReadOnly(native) &&
      !named.has(native.column),
  );
}

/** Whether two documents give one key the same value. */
function RepeatsKey(
  key: readonly ColumnDescriptor[],
  inserted: readonly (readonly InsertedColumn[])[],
  { spelling }: Dialect,
): boolean {
  const keys = inserted
    .map((columns) =>
      key.flatMap(({ column }) =>
        columns
          .filter((one) => one.column === column)
          .map(({ value }) => Bind(value, spelling)),
      ),
    )
    .filter((parts) => parts.length === key.length)
    .map((parts) => JSON.stringify(parts));
  return new Set(keys).size < keys.length;
}

/**
 * Inserts each document and answers the keys in input order. A column a document leaves out takes
 * its `DEFAULT`, and a clash on another unique index than the key fails, with an upsert too.
 *
 * Where an insert settles a taken key by itself, every document goes in one statement that answers
 * the keys, those the server generated included. Elsewhere documents that follow each other and name
 * the same columns share a statement where the relation {@link ExternalRelation.insertsTogether}, and
 * any other has its own, all in one transaction. The insert answers the rows' `_id`s where the
 * engine's inserts answer, and on MySQL they are read back right after it, by the keys the payloads
 * gave or the ones the server generated.
 *
 * There, each document of an upsert has its own statement: it finds the row by its key, locking it,
 * and updates it instead. So does one whose insert the server would refuse before it found the row
 * that takes its place.
 */
export function ExternalInsert(
  target: WriteTarget,
  stage: QueryStage,
  context: DecodingContext,
): ExternalWrite {
  const key = RequireKey(target);
  const external = ExternalOf(target);
  const conflict = ConflictOf(stage);
  const payloads = InsertedDocuments(stage).map((document) =>
    SplitExternalPayload(document, target.origin.model, context, "insert"),
  );
  const { refused, check } = CheckValues(external, payloads, "insert", context);
  if (refused.length > 0) {
    throw InvalidValues(refused);
  }
  const inserted = payloads.map((payload) =>
    InsertedColumns(external, payload, context),
  );
  const { dialect } = context;
  const syntax = dialect.sql.writes.conflict;
  const isOneByOne =
    conflict !== undefined &&
    syntax?.checksProposed === true &&
    (RepeatsKey(key, inserted, dialect) ||
      inserted.some((columns) => LeavesOutRequired(target, columns)));
  if (syntax && inserted.length > 0 && !isOneByOne) {
    const upsert = conflict && { conflict, syntax };
    const inserts = inserted.map((columns) =>
      SettledInsert(target, key, columns, upsert, dialect),
    );
    return {
      kind: "ids",
      statements: syntax.answered(inserts, ID_COLUMN),
      check,
    };
  }
  const row = (columns: readonly InsertedColumn[]) =>
    InsertRow(target, key, columns, conflict, context);
  if (external.insertsTogether && !conflict && inserted.length > 1) {
    return {
      kind: "batches",
      batches: InsertBatches(external, key, inserted, row, dialect),
      rows: () => inserted.map(row),
      check,
    };
  }
  return { kind: "rows", rows: inserted.map(row), check };
}
