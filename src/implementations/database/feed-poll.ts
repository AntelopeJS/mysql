import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";

import { type Sql, ident, sql } from "../../statement";
import type { Row } from "../../connection";
import type { ChangeOperation, TableName } from "../../dialect";
import type { PollRequest } from "../../dialect/capture";
import { StateOf, UnsignedOf } from "../../dialect/log-cells";
import { BOOL, JsonOf, type SqlType } from "./types";
import { EVENT_ALIAS, type FeedPlan } from "./feed-pipeline";
import { DecodeCell, type RowObject, type RowValue } from "./result";
import { IsDocument } from "./guards";
import { NEW_IMAGE_COLUMN, OLD_IMAGE_COLUMN } from "./utils";

/** What a feed watches: the physical table its triggers log, and the stored instance it reads. */
export interface FeedTarget {
  readonly schemaId: string;
  readonly tableId: string;
  readonly table: TableName;
  readonly instance: typeof CROSS_INSTANCE | string;
}

/** One side of an event as the poll answered it: what it projects, and whether it matched. */
interface LoggedSide {
  readonly doc: RowValue;
  readonly matched: boolean;
}

/**
 * One log row a poll scanned, with the sides its images have. An event neither side of which
 * passed the feed's stages has neither.
 */
export interface LoggedEvent {
  readonly seq: bigint;
  readonly op: ChangeOperation;
  readonly old?: LoggedSide;
  readonly new?: LoggedSide;
}

/** What one poll read: where the log stands, for the feed's position, and the rows scanned, in `seq` order. */
interface PolledRows {
  readonly head: Row;
  readonly scanned: readonly LoggedEvent[];
}

const OPERATIONS: readonly ChangeOperation[] = ["added", "modified", "removed"];

const EVENT = ident(EVENT_ALIAS);

/** One polled side, read only where the log row holds that image: an insert has no old row. */
function Side(image: string, statement: Sql): Sql {
  return sql`CASE WHEN ${EVENT}.${ident(image)} IS NOT NULL THEN (${statement}) END`;
}

/**
 * What a poll asks for `plan` over `target`. A side is answered only for an event either side of
 * which passed the feed's stages: an engine builds a side's document whenever it is read, and one
 * that refuses a document nested too deep would fail the poll over an event the feed never delivers.
 */
export function RequestOf(
  plan: FeedPlan,
  target: FeedTarget,
  limit: number,
  intervalMs: number,
): PollRequest {
  const old = Side(OLD_IMAGE_COLUMN, plan.matches.old);
  const now = Side(NEW_IMAGE_COLUMN, plan.matches.new);
  const admitted = sql`(COALESCE(${old}, FALSE) OR COALESCE(${now}, FALSE))`;
  const shown = (image: string, statement: Sql) =>
    sql`CASE WHEN ${admitted} THEN ${Side(image, statement)} END`;
  return {
    table: target.table,
    instance: target.instance === CROSS_INSTANCE ? undefined : target.instance,
    limit,
    intervalMs,
    alias: EVENT_ALIAS,
    old: shown(OLD_IMAGE_COLUMN, plan.old),
    new: shown(NEW_IMAGE_COLUMN, plan.new),
  };
}

function OperationOf(row: Row): ChangeOperation {
  const op = row.get("op");
  const operation = OPERATIONS.find((known) => known === op);
  if (!operation) {
    throw new Error(
      `The change log holds a row whose operation is ${String(op)}`,
    );
  }
  return operation;
}

/** A side's `{doc, matched}`, with the instants the projection declares revived. */
function SideOf(
  row: Row,
  column: string,
  type: SqlType,
): LoggedSide | undefined {
  const cell = row.get(column);
  if (cell === null || cell === undefined) {
    return undefined;
  }
  const side: RowValue = DecodeCell(cell, JsonOf({ doc: type, matched: BOOL }));
  if (!IsDocument(side)) {
    throw new Error(`A change feed's ${column} is not a document`);
  }
  const document: RowObject = side;
  return { doc: document.doc ?? null, matched: document.matched === true };
}

function EventOf(row: Row, type: SqlType): LoggedEvent {
  return {
    seq: UnsignedOf(row, "seq"),
    op: OperationOf(row),
    old: SideOf(row, "old_side", type),
    new: SideOf(row, "new_side", type),
  };
}

/** Reads a poll's rows: one says where the log stands and holds no event when there is none to read. */
export function ReadPoll(rows: readonly Row[], type: SqlType): PolledRows {
  return {
    head: StateOf(rows),
    scanned: rows
      .filter((row) => row.get("seq") !== null)
      .map((row) => EventOf(row, type)),
  };
}
