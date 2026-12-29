import assert from "node:assert";

import {
  IsQueryStage,
  type QueryStage,
  UpdatesByFunction,
} from "@antelopejs/interface-database/common";

import type { Dialect } from "../../dialect";
import { type HeldConnection, Read } from "../../connection";
import type { RowMatch, TargetedRows } from "../../dialect/write-types";
import { type Sql, ident, join, sql } from "../../statement";
import type { DecodingContext } from "./context";
import { FIRST_OPERAND } from "./stage";
import { OUTPUT_COLUMN, SetProjection } from "./relation";
import { Render } from "./render";
import { ID_COLUMN } from "./utils";
import { QualifiedColumn } from "./sql";
import type { ColumnDescriptor } from "./external-types";
import {
  type AssertedKey,
  type ExternalAssignment,
  type ExternalPayload,
  type ExternalWriteMode,
  KeyFieldValue,
  KeyValue,
  SplitExternalPayload,
} from "./external-payload";
import {
  AliasedTable,
  Cleared,
  type ExternalInsertBatch,
  type ExternalInsertRow,
  type ExternalWrite,
  ExternalOf,
  IdOfWrittenRow,
  Overwriting,
  RequireKey,
  type ServerCheck,
  CheckValues,
  VerdictColumn,
  WriteColumn,
  Written,
} from "./external-write-shared";
import { ExternalInsert } from "./external-insert";
import {
  ExternalWriteFailure,
  InvalidValues,
  type RefusedValue,
} from "./external-errors";
import { Atomically, InTransaction } from "./transaction";
import {
  Assignment,
  SelectionOf,
  WRITE_ALIAS,
  type WriteTarget,
} from "./writes-shared";
import { ClassifyMember, type DocumentView, StageOperand } from "./member";
import { Assert } from "./guards";

const SOURCE_ALIAS = "src";
const VERDICTS_ALIAS = "verdicts";
const AND = sql` AND `;
const COMMA = sql`, `;

type ExternalWriteCompiler = (
  target: WriteTarget,
  stage: QueryStage,
  context: DecodingContext,
) => ExternalWrite;

/** The precision a read answers a column at, which is what "unchanged since it was read" means. */
function AsRead(dialect: Dialect, value: Sql, descriptor: ColumnDescriptor) {
  return dialect.external.types.asRead(descriptor.kind, value);
}

/**
 * One guarded assignment: the column keeps its stored value when the incoming value equals what a
 * read of it answers, so a whole row written back damages nothing a lossy reading could not spell.
 */
function GuardedAssignment(
  dialect: Dialect,
  assignment: ExternalAssignment,
): Sql {
  const descriptor = assignment.descriptor;
  if (assignment.toDefault) {
    return Assignment(dialect, descriptor.column, Cleared(descriptor));
  }
  const same = SameRead(assignment);
  const written = Written(descriptor, assignment.value);
  return Assignment(
    dialect,
    descriptor.column,
    sql`(CASE WHEN ${same} THEN ${WriteColumn(descriptor.column)} ELSE ${Overwriting(descriptor, written)} END)`,
  );
}

/** Whether the incoming value reads as the column's stored one does, which leaves the column as it is. */
function SameRead(assignment: ExternalAssignment): Sql {
  const descriptor = assignment.descriptor;
  const read = descriptor.value(WriteColumn(descriptor.column));
  return descriptor.unchanged(read, assignment.value.sql);
}

/** Whether the column already reads as its default does; nothing where no column can. */
function AtDefault({ descriptor }: ExternalAssignment): Sql | undefined {
  const { column, defaultRead } = descriptor;
  const stored = WriteColumn(column);
  return (
    defaultRead &&
    descriptor.unchanged(descriptor.value(stored), defaultRead(stored))
  );
}

/** Rows whose read differs from what is written: an unchanged write touches no row, and counts 0. */
function Changed(assignments: ExternalAssignment[]): Sql[] {
  const same = assignments.map((assignment) =>
    assignment.toDefault ? AtDefault(assignment) : SameRead(assignment),
  );
  const compared = same.filter((each) => each !== undefined);
  return compared.length === 0 || compared.length < same.length
    ? []
    : [sql`(NOT (${join(compared, AND)}))`];
}

/**
 * A key field's claim, at the precision a read of it answers, so the value a whole-row edit read
 * back names the row it was read from, however lossy the field's kind.
 */
function KeyFieldAssertion(
  claim: ExternalPayload["keyFields"][number],
  context: DecodingContext,
): Sql {
  const dialect = context.dialect;
  const descriptor = claim.descriptor;
  const read = descriptor.value(WriteColumn(descriptor.column));
  const incoming = KeyFieldValue(claim, context).sql;
  return sql`(${AsRead(dialect, read, descriptor)} = ${AsRead(dialect, incoming, descriptor)})`;
}

/** A key column the payload claims through `_id`, as the row must already hold it. */
function Assertion(asserted: AssertedKey, context: DecodingContext): Sql {
  const value = KeyValue(asserted, context).sql;
  const convert = asserted.descriptor.conversion;
  return sql`(${WriteColumn(asserted.descriptor.column)} = ${convert ? convert(value, "=") : value})`;
}

/** A wide key matched part by part off the `_id` the read projected, or by `_id` itself. */
function MatchedKey(
  dialect: Dialect,
  key: ColumnDescriptor[],
  id: Sql,
  native: boolean,
): RowMatch[] {
  if (!native) {
    return [{ written: IdOfWrittenRow(dialect, key), selected: id }];
  }
  const parts = dialect.external.types.idParts(id, key.length);
  return key.map((part, position) => ({
    written: WriteColumn(part.column),
    selected: part.conversion
      ? part.conversion(parts[position], "=")
      : parts[position],
  }));
}

/**
 * The rows the read pipeline selected, matched by their key. The read projects the bare key
 * column where it can, so the client's key index serves the match; a wide key is matched part by
 * part off its `_id`, and a read past a wrap that hid the columns compares `_id` itself.
 */
function RowsOf(
  target: WriteTarget,
  key: ColumnDescriptor[],
  context: DecodingContext,
): TargetedRows {
  const dialect = context.dialect;
  const id = target.relation.source.field(ID_COLUMN);
  const native = id.native;
  const single = key.length === 1 && native !== undefined;
  const selection = SelectionOf(target.relation);
  const projected = SetProjection(
    target.relation,
    single ? { ...id, sql: native.sql } : id,
  );
  const value = QualifiedColumn(SOURCE_ALIAS, OUTPUT_COLUMN);
  return {
    table: AliasedTable(ExternalOf(target)),
    alias: WRITE_ALIAS,
    read: Render(projected),
    readAlias: SOURCE_ALIAS,
    on: single
      ? [{ written: WriteColumn(key[0].column), selected: value }]
      : MatchedKey(dialect, key, value, native !== undefined),
    selection,
  };
}

/** Whether an update resets a column to a `DEFAULT` the server computes, such as `CURRENT_TIMESTAMP`. */
function ResetsComputedDefault(assignments: ExternalAssignment[]): boolean {
  return assignments.some(
    (assignment) =>
      assignment.toDefault === true &&
      assignment.descriptor.defaultExpression !== null,
  );
}

function DocumentOf(stage: QueryStage): DocumentView {
  Assert(
    !(IsQueryStage(stage, "update") && UpdatesByFunction(stage)),
    () =>
      `The '${stage.stage}' stage on an external relation takes a document, received a function; an expression mapper is not supported on external relations in this version`,
  );
  const { document, kind } = ClassifyMember(StageOperand(stage, FIRST_OPERAND));
  Assert(
    document,
    () =>
      `The '${stage.stage}' stage on an external relation takes a document, received ${kind}; an expression mapper is not supported on external relations in this version`,
  );
  return document;
}

/** The condition a targeted row meets where the payload names its key too. */
function Claims(payload: ExternalPayload, context: DecodingContext): Sql[] {
  return [
    ...[...payload.asserted.values()].map((asserted) =>
      Assertion(asserted, context),
    ),
    ...payload.keyFields.map((claim) => KeyFieldAssertion(claim, context)),
  ];
}

function ChangeStatement(
  target: WriteTarget,
  rows: TargetedRows,
  assignments: ExternalAssignment[],
  conditions: readonly Sql[],
  { dialect }: DecodingContext,
): Sql | undefined {
  if (assignments.length === 0) {
    return undefined;
  }
  const set = join(
    assignments.map((assignment) => GuardedAssignment(dialect, assignment)),
    COMMA,
  );
  return dialect.sql.writes.update(rows, {
    set,
    where: [...conditions, ...Changed(assignments)],
    computedDefault: ResetsComputedDefault(assignments),
    isSingle: target.relation.single,
  });
}

/** Whether each value is the one every targeted row already reads as; not where there is no such row. */
function AlreadyRead(
  { table, read, readAlias, on }: TargetedRows,
  claims: readonly Sql[],
  kept: readonly ExternalAssignment[],
): Sql {
  const columns = kept.map((_, position) => ident(VerdictColumn(position)));
  const verdicts = kept.map(
    (assignment, position) =>
      sql`CASE WHEN ${SameRead(assignment)} THEN 1 ELSE 0 END AS ${columns[position]}`,
  );
  const matches = on.map(
    ({ written, selected }) => sql`${written} = ${selected}`,
  );
  const targeted = sql`SELECT ${join(verdicts, COMMA)} FROM ${table} INNER JOIN (${read}) AS ${ident(readAlias)} ON ${join([...matches, ...claims], AND)}`;
  const lowest = columns.map((column) => sql`MIN(${column}) AS ${column}`);
  return sql`SELECT ${join(lowest, COMMA)} FROM (${targeted}) AS ${ident(VERDICTS_ALIAS)}`;
}

function ChangeWrite(mode: ExternalWriteMode): ExternalWriteCompiler {
  return (target, stage, context) => {
    const key = RequireKey(target);
    const payload = SplitExternalPayload(
      DocumentOf(stage),
      target.origin.model,
      context,
      mode,
    );
    const { assignments } = payload;
    const rows = RowsOf(target, key, context);
    const claims = Claims(payload, context);
    return {
      kind: "count",
      statement: ChangeStatement(target, rows, assignments, claims, context),
      ...CheckValues(ExternalOf(target), [payload], mode, context),
      keeping: (refused) => {
        const refusals = new Map(refused.map((value) => [value.field, value]));
        const kept = assignments.filter(({ field }) => refusals.has(field));
        const written = assignments.filter(({ field }) => !refusals.has(field));
        const conditions = [...claims, ...kept.map(SameRead)];
        return {
          kind: "count",
          statement: ChangeStatement(
            target,
            rows,
            written,
            conditions,
            context,
          ),
          check: {
            statement: AlreadyRead(rows, claims, kept),
            refusals: kept.flatMap(({ field }) => refusals.get(field) ?? []),
          },
        };
      },
    };
  };
}

const ExternalDelete: ExternalWriteCompiler = (target, _stage, context) => {
  const rows = RowsOf(target, RequireKey(target), context);
  return {
    kind: "count",
    statement: context.dialect.sql.writes.remove(rows),
  };
};

/** The writes of an external relation, by stage. */
const EXTERNAL_WRITES = new Map<string, ExternalWriteCompiler>([
  ["insert", ExternalInsert],
  ["update", ChangeWrite("update")],
  ["replace", ChangeWrite("replace")],
  ["delete", ExternalDelete],
]);

/** Compiles a terminal write to an external relation; `atomicMutation` is refused before this. */
export function CompileExternalWrite(
  target: WriteTarget,
  stage: QueryStage,
  context: DecodingContext,
): ExternalWrite {
  const compile = EXTERNAL_WRITES.get(stage.stage);
  Assert(compile, () => `Unsupported write stage '${stage.stage}'`);
  return compile(target, stage, context);
}

/**
 * One document of an insert, or of an upsert that found its row; answers the row's `_id`, or nothing
 * for a document a trigger left out.
 */
async function InsertOne(
  row: ExternalInsertRow,
  connection: HeldConnection,
): Promise<string | undefined> {
  const upsert = row.upsert;
  const [found] = upsert ? await connection.read(upsert.lock) : [];
  if (found) {
    if (upsert?.update) {
      await connection.write(upsert.update);
    }
    return String(found.get(ID_COLUMN));
  }
  if (row.returning) {
    const [inserted] = await connection.read(row.returning);
    return inserted && String(inserted.get(ID_COLUMN));
  }
  await connection.write(row.insert);
  const [written] = await connection.read(row.readId);
  assert(written, "The row an insert wrote is found by the key it was given");
  return String(written.get(ID_COLUMN));
}

function InsertRows(rows: readonly ExternalInsertRow[]): Promise<string[]> {
  return InTransaction(async (connection) => {
    const ids: string[] = [];
    for (const row of rows) {
      const id = await InsertOne(row, connection);
      if (id !== undefined) {
        ids.push(id);
      }
    }
    return ids;
  });
}

/**
 * The most rows of an insert a session keeps prepared. MySQL keeps some 3 KB for each of them, and
 * batches of any size would each keep a statement of their own.
 */
const KEPT_ROWS = 32;

/** A batch whose rows were not all answered, which rolls its transaction back. */
class UnansweredBatch extends Error {}

/** The documents of one batch inserted; answers the rows' `_id`s. */
async function InsertBatch(
  { count, insert, answers }: ExternalInsertBatch,
  connection: HeldConnection,
): Promise<string[]> {
  const ids: string[] = [];
  try {
    if (insert) {
      await connection.write(insert);
    }
    for (const answer of answers) {
      for (const row of await connection.read(answer)) {
        ids.push(String(row.get(ID_COLUMN)));
      }
    }
  } finally {
    if (count > KEPT_ROWS) {
      connection.forget?.(insert ?? answers[0]);
    }
  }
  if (ids.length !== count) {
    throw new UnansweredBatch();
  }
  return ids;
}

/**
 * Whether the rows of a failed batch run again one by one: where it did not answer them all, or the
 * server refused it for nothing a document does, such as too few numbers left for all of them.
 */
function RunsAlone(error: Error, { errors, external }: Dialect): boolean {
  return (
    error instanceof UnansweredBatch ||
    (errors.classify(error).kind === "server" &&
      !external.failure(error, false))
  );
}

/** Runs an insert by its batches, else by its rows. */
async function InsertBatches(
  batches: readonly ExternalInsertBatch[],
  rows: () => readonly ExternalInsertRow[],
  dialect: Dialect,
): Promise<string[]> {
  try {
    return await InTransaction(async (connection) => {
      const ids: string[] = [];
      for (const batch of batches) {
        ids.push(...(await InsertBatch(batch, connection)));
      }
      return ids;
    });
  } catch (err) {
    if (err instanceof Error && RunsAlone(err, dialect)) {
      return InsertRows(rows());
    }
    throw err;
  }
}

/** The constants the server says no to. */
async function RefusedByServer({
  statement,
  refusals,
}: ServerCheck): Promise<RefusedValue[]> {
  const [verdicts] = await Read(statement);
  return refusals.filter(
    (_, position) => Number(verdicts?.get(VerdictColumn(position))) !== 1,
  );
}

async function Execute(
  write: ExternalWrite,
  dialect: Dialect,
): Promise<string[] | number> {
  const refused = [
    ...(write.refused ?? []),
    ...(write.check ? await RefusedByServer(write.check) : []),
  ];
  if (refused.length > 0) {
    if (!write.keeping) {
      throw InvalidValues(refused);
    }
    return Execute(write.keeping(refused), dialect);
  }
  if (write.kind === "count") {
    const { statement } = write;
    return statement
      ? Atomically((connection) => connection.write(statement))
      : 0;
  }
  if (write.kind === "ids") {
    return Atomically(async (connection) => {
      const ids: string[] = [];
      for (const statement of write.statements) {
        for (const row of await connection.read(statement)) {
          ids.push(String(row.get(ID_COLUMN)));
        }
      }
      return ids;
    });
  }
  if (write.kind === "batches") {
    return InsertBatches(write.batches, write.rows, dialect);
  }
  return write.rows.length === 0 ? [] : InsertRows(write.rows);
}

/**
 * Runs a terminal write to an external relation: its constants checked before anything runs, an
 * insert's keys read back in input order, a write that changes nothing answered 0, and a refusal
 * the server reports read as what it means rather than as an errno. Each write runs in a
 * transaction, so one that fails, after the rows it changed included, changes none on a table
 * whose engine rolls back. An update or a delete runs once at the session's isolation, as its
 * statement alone would; an insert runs at READ COMMITTED and again after a deadlock.
 */
export async function RunExternalWrite(
  target: WriteTarget,
  stage: QueryStage,
  context: DecodingContext,
): Promise<string[] | number> {
  const write = CompileExternalWrite(target, stage, context);
  try {
    return await Execute(write, context.dialect);
  } catch (err) {
    throw err instanceof Error
      ? ExternalWriteFailure(
          context.dialect,
          err,
          ExternalOf(target),
          stage.stage === "delete",
        )
      : err;
  }
}
