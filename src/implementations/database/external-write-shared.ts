import assert from "node:assert";

import type { Dialect } from "../../dialect";
import type { CheckedValue } from "../../dialect/external";
import { type Sql, ident, join, sql } from "../../statement";
import type { ExternalRelation } from "./fields";
import { KeylessRefusal } from "./external-refusals";
import type { RefusedValue } from "./external-errors";
import { type Compiled, QualifiedColumn } from "./sql";
import type { ColumnDescriptor } from "./external-types";
import type { ExternalPayload, ExternalWriteMode } from "./external-payload";
import { WRITE_ALIAS, type WriteTarget } from "./writes-shared";
import { ClassifyMember, type Member } from "./member";
import type { DecodingContext } from "./context";
import { DecodeValue } from "./value";
import { WrittenAs } from "./readings";
import { Assert } from "./guards";

/**
 * One document an `insert` writes: the statement, the read that answers the row's `_id` in the
 * same transaction, and, for an upsert whose key the document names, the read that answers the
 * `_id` of an existing row and the update that replaces the insert when it does.
 */
export interface ExternalInsertRow {
  readonly insert: Sql;
  /** The insert answering the written row's `_id`, where the engine's inserts answer. */
  readonly returning?: Sql;
  readonly readId: Sql;
  readonly upsert?: { readonly lock: Sql; readonly update?: Sql };
}

/**
 * Consecutive documents one statement inserts, and the statements that answer the `_id`s of their
 * rows in input order. They miss a row whose key is not the one its document gave or the server's
 * numbering tells.
 */
export interface ExternalInsertBatch {
  readonly count: number;
  /** Absent where the engine's inserts answer, so that `answers` inserts the rows. */
  readonly insert?: Sql;
  readonly answers: readonly Sql[];
}

/**
 * What a write to an external relation runs, and so how it is answered: `count` by the rows one
 * statement matched, with no statement for a write that names nothing to change; `ids` by one
 * statement that answers each written row's `_id` in input order; `rows` by the rows of an insert,
 * run one by one in one transaction; `batches` by several rows at a time in one transaction, or by
 * its `rows` where the batches do not answer them all.
 */
type ExternalStatement =
  | { readonly kind: "count"; readonly statement?: Sql }
  | { readonly kind: "ids"; readonly statements: readonly Sql[] }
  | { readonly kind: "rows"; readonly rows: readonly ExternalInsertRow[] }
  | {
      readonly kind: "batches";
      readonly batches: readonly ExternalInsertBatch[];
      readonly rows: () => readonly ExternalInsertRow[];
    };

/**
 * The constants of a write only the server can check: one row of a column per constant, 0 for one
 * its column cannot hold, and what each refusal says, in the same order.
 */
export interface ServerCheck {
  readonly statement: Sql;
  readonly refusals: readonly RefusedValue[];
}

/** What the constants of a write came to: those a column cannot hold, and what the server must be asked. */
export interface CheckedValues {
  readonly refused: readonly RefusedValue[];
  readonly check?: ServerCheck;
}

/** What a write to an external relation compiles to. */
export type ExternalWrite = ExternalStatement &
  Partial<CheckedValues> & {
    /** The same write where every row it changes already reads as the `refused` values, which it leaves alone. */
    readonly keeping?: (refused: readonly RefusedValue[]) => ExternalWrite;
  };

export function ExternalOf(target: WriteTarget): ExternalRelation {
  const { external } = target.origin.model;
  assert(external, "An external write needs the relation it targets");
  return external;
}

/** The key a write needs: a relation without one is read-only. */
export function RequireKey(target: WriteTarget): ColumnDescriptor[] {
  const external = ExternalOf(target);
  if (!external.key) {
    throw KeylessRefusal(external);
  }
  return external.key;
}

export function Table(external: ExternalRelation): Sql {
  return sql`${ident(external.schema)}.${ident(external.table)}`;
}

export function AliasedTable(external: ExternalRelation): Sql {
  return sql`${Table(external)} AS ${ident(WRITE_ALIAS)}`;
}

export function WriteColumn(column: string): Sql {
  return QualifiedColumn(WRITE_ALIAS, column);
}

/** `_id` as a read of the written row answers it: the key's text, a JSON array for a wide key. */
export function IdOfWrittenRow(
  dialect: Dialect,
  key: readonly ColumnDescriptor[],
  column: (name: string) => Sql = WriteColumn,
): Sql {
  const parts = key.map((part) => part.value(column(part.column)));
  return parts.length === 1
    ? parts[0]
    : dialect.external.types.compositeId(parts);
}

/** A value brought into its column's type, as a write stores it over the one the column holds. */
export function Overwriting(descriptor: ColumnDescriptor, written: Sql): Sql {
  const { column, overwriting } = descriptor;
  return overwriting ? overwriting(WriteColumn(column), written) : written;
}

/** What a column a document leaves out is reset to: its default, or NULL where it has none. */
export function Cleared(descriptor: ColumnDescriptor): Sql {
  return descriptor.hasDefault
    ? (descriptor.initial ?? sql`DEFAULT`)
    : Overwriting(descriptor, sql`NULL`);
}

/** A value brought into its column's type, for a column a write may assign. */
export function Written(descriptor: ColumnDescriptor, value: Compiled): Sql {
  Assert(descriptor.writing, () => `Column ${descriptor.label} has no writing`);
  return descriptor.writing(value.sql);
}

/** A constant a check can read, or nothing for a value only the statement computes. */
function CheckedOf(raw: Member): CheckedValue | undefined {
  switch (raw.kind) {
    case "text":
    case "number":
    case "boolean":
    case "date":
      return raw;
    default:
      return undefined;
  }
}

interface ValueCheck {
  path: string;
  field: string;
  descriptor: ColumnDescriptor;
  raw: Member;
}

function CheckOf(
  external: ExternalRelation,
  field: string,
  descriptor: ColumnDescriptor,
  raw: Member,
): ValueCheck {
  return {
    path: `${external.schema}.${external.table}.${field}`,
    field,
    descriptor,
    raw,
  };
}

/** The constants a write must check: its assignments, and on insert the key it names. */
function ChecksOf(
  external: ExternalRelation,
  payload: ExternalPayload,
  mode: ExternalWriteMode,
): ValueCheck[] {
  const checks = payload.assignments.flatMap((assignment) =>
    assignment.raw === undefined
      ? []
      : [
          CheckOf(
            external,
            assignment.field,
            assignment.descriptor,
            assignment.raw,
          ),
        ],
  );
  if (mode !== "insert") {
    return checks;
  }
  for (const asserted of payload.asserted.values()) {
    const column = asserted.descriptor.column;
    const raw = ClassifyMember(asserted.raw);
    checks.push(CheckOf(external, column, asserted.descriptor, raw));
  }
  for (const claim of payload.keyFields) {
    checks.push(CheckOf(external, claim.field, claim.descriptor, claim.raw));
  }
  return checks;
}

function RefusalOf(check: ValueCheck, reason: string): RefusedValue {
  return {
    field: check.field,
    message: `Field '${check.path}' cannot hold ${check.raw.json()}: ${reason}`,
  };
}

/** The name a server check answers a constant's verdict under. */
export function VerdictColumn(position: number): string {
  return `c${position}`;
}

/** What the server is asked of the constants whose column says whether it can hold one. */
function AskServer(
  checks: readonly ValueCheck[],
  context: DecodingContext,
): ServerCheck | undefined {
  const verdicts: Sql[] = [];
  const refusals: RefusedValue[] = [];
  for (const check of checks) {
    const { kind, native, valid } = check.descriptor;
    const decoded = valid && DecodeValue(check.raw, context);
    if (valid && decoded) {
      const subject = `Field '${check.path}'`;
      const value = WrittenAs(context.dialect, decoded, kind, subject);
      const verdict = ident(VerdictColumn(verdicts.length));
      verdicts.push(sql`${valid(value.sql)} AS ${verdict}`);
      refusals.push(RefusalOf(check, `the column is ${native}`));
    }
  }
  return verdicts.length === 0
    ? undefined
    : { statement: sql`SELECT ${join(verdicts, sql`, `)}`, refusals };
}

/**
 * The constants that fail their column's check. A server that refuses such a value itself may name
 * only its type, and may round one silently. Answers also what the server must be asked before the
 * write runs, on an engine that can say whether a column holds a value.
 */
export function CheckValues(
  external: ExternalRelation,
  payloads: readonly ExternalPayload[],
  mode: ExternalWriteMode,
  context: DecodingContext,
): CheckedValues {
  const checks = payloads.flatMap((payload) =>
    ChecksOf(external, payload, mode),
  );
  const refused = checks.flatMap((check) => {
    const value = CheckedOf(check.raw);
    const reason =
      value === undefined ? undefined : check.descriptor.check?.(value);
    return reason === undefined ? [] : [RefusalOf(check, reason)];
  });
  return { refused, check: AskServer(checks, context) };
}
