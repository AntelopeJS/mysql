import type { Dialect } from "../../dialect";
import {
  Bind,
  HoldsSubselect,
  type Sql,
  ident,
  int,
  join,
  param,
  sql,
} from "../../statement";
import { type BatchLimits, BytesOf, Packed } from "./batches";
import type { ExternalRelation } from "./fields";
import type { ColumnDescriptor } from "./external-types";
import {
  Answering,
  GENERATED_KEY,
  HeldValue,
  InsertOf,
  type InsertedColumn,
  KeyMatch,
  KeyValues,
} from "./external-insert-shared";
import {
  AliasedTable,
  type ExternalInsertBatch,
  type ExternalInsertRow,
  IdOfWrittenRow,
  WriteColumn,
} from "./external-write-shared";
import { ID_COLUMN } from "./utils";

/** What separates two numbers the server gives in turn. */
const KEY_STEP = sql`@@auto_increment_increment`;

const POSITION = ident("position");
const READ = ident("read");

/** The most given keys one `SELECT` reads back. */
const READ_KEYS = 256;

/**
 * How many documents and about how many bytes one `INSERT` holds at most, half of a
 * `max_allowed_packet` of 1 MiB. A document larger than that goes alone.
 */
const BATCH_LIMITS: BatchLimits = { rows: 1_000, bytes: 512 * 1_024 };

/** Whether the server numbers a document: it gives no value to a column of the key, or a 0. */
function IsNumbered(
  key: readonly ColumnDescriptor[],
  columns: readonly InsertedColumn[],
  { spelling }: Dialect,
): boolean {
  return key.some((part) => {
    const given = columns.find(({ column }) => column === part.column);
    return (
      !given ||
      (part.identity !== null &&
        Bind(given.value, spelling).args.some((arg) => Number(arg) === 0))
    );
  });
}

/**
 * Reads the `_id` of each row of an `INSERT` that left its one key column to the server. InnoDB
 * reserves the numbers of an `INSERT … VALUES` at once, so its rows take successive ones in order.
 */
function ReadNumbered(
  part: ColumnDescriptor,
  count: number,
  id: Sql,
  from: Sql,
): Sql {
  const column = WriteColumn(part.column);
  const last = sql`${GENERATED_KEY} + CAST(${param(count - 1)} AS UNSIGNED) * ${KEY_STEP}`;
  return sql`SELECT ${id} FROM ${from} WHERE ${column} BETWEEN ${GENERATED_KEY} AND ${last} AND MOD(${column}, ${KEY_STEP}) = MOD(${GENERATED_KEY}, ${KEY_STEP}) ORDER BY ${column}`;
}

/** The least power of two that is not under `count`. */
function PowerOfTwo(count: number): number {
  return 2 ** Math.ceil(Math.log2(count));
}

/**
 * Reads the `_id` of each row by the key its document gave. A server keeps some 16 KB for each key
 * of a prepared read, so a read holds a power of two of them, the last key again to fill it up, and
 * few reads differ.
 */
function ReadGiven(
  key: readonly ColumnDescriptor[],
  keys: readonly ReadonlyMap<string, Sql>[],
  id: Sql,
  from: Sql,
): Sql[] {
  const matches = keys.map((values) =>
    KeyMatch(key, (part) => HeldValue(part, values)),
  );
  const reads: Sql[] = [];
  for (let start = 0; start < matches.length; start += READ_KEYS) {
    const chosen = matches.slice(start, start + READ_KEYS);
    const count = chosen.length;
    const selects = Array.from(
      { length: PowerOfTwo(count) },
      (_, position) =>
        sql`SELECT ${int(position)} AS ${POSITION}, ${id} FROM ${from} WHERE ${chosen[Math.min(position, count - 1)]}`,
    );
    reads.push(
      sql`SELECT ${ident(ID_COLUMN)} FROM (${join(selects, sql` UNION ALL `)}) AS ${READ} WHERE ${POSITION} < ${param(count)} ORDER BY ${POSITION}`,
    );
  }
  return reads;
}

function InsertBatch(
  external: ExternalRelation,
  key: readonly ColumnDescriptor[],
  documents: readonly (readonly InsertedColumn[])[],
  dialect: Dialect,
): ExternalInsertBatch {
  const keys = documents.map((columns) => KeyValues(external, key, columns));
  const parts = InsertOf(external, documents);
  const count = documents.length;
  const { writes } = dialect.sql;
  if (writes.answersInserts) {
    return { count, answers: [Answering(parts, key, dialect)] };
  }
  const from = AliasedTable(external);
  const id = sql`${IdOfWrittenRow(dialect, key)} AS ${ident(ID_COLUMN)}`;
  return {
    count,
    insert: writes.insert(parts),
    answers: IsNumbered(key, documents[0], dialect)
      ? [ReadNumbered(key[0], count, id, from)]
      : ReadGiven(key, keys, id, from),
  };
}

/** One document as the batch of its own statements. */
function Alone({
  insert,
  returning,
  readId,
}: ExternalInsertRow): ExternalInsertBatch {
  return returning
    ? { count: 1, answers: [returning] }
    : { count: 1, insert, answers: [readId] };
}

/**
 * The columns a document names, which those of one statement share so that each keeps its defaults,
 * or nothing for a document that goes alone: one that names none, and one that reads a table, which
 * could hold the rows before it. So does one the server numbers, on an engine whose inserts do not
 * answer, unless it leaves out a key of one column.
 */
function SharedColumns(
  key: readonly ColumnDescriptor[],
  columns: readonly InsertedColumn[],
  dialect: Dialect,
): string | undefined {
  const names = columns.map(({ column }) => column);
  const isUnread =
    !dialect.sql.writes.answersInserts &&
    IsNumbered(key, columns, dialect) &&
    (key.length > 1 || names.includes(key[0].column));
  return names.length === 0 ||
    isUnread ||
    columns.some(({ value }) => HoldsSubselect(value))
    ? undefined
    : JSON.stringify(names);
}

/** The statements that insert the documents, several at a time, given those that insert one of them. */
export function InsertBatches(
  external: ExternalRelation,
  key: readonly ColumnDescriptor[],
  inserted: readonly (readonly InsertedColumn[])[],
  row: (columns: readonly InsertedColumn[]) => ExternalInsertRow,
  dialect: Dialect,
): ExternalInsertBatch[] {
  const cost = (columns: readonly InsertedColumn[]) =>
    columns.reduce((total, { value }) => total + BytesOf(value, dialect), 0);
  const batches = Packed(inserted, BATCH_LIMITS, cost, (columns) =>
    SharedColumns(key, columns, dialect),
  );
  return batches.map((documents) =>
    documents.length === 1
      ? Alone(row(documents[0]))
      : InsertBatch(external, key, documents, dialect),
  );
}
