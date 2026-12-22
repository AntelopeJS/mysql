import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";

import type { Row } from "../../connection";
import type { ChangeOperation, TableName } from "../../dialect";
import type { PollRequest } from "../../dialect/capture";
import { StateOf, UnsignedOf } from "../../dialect/log-cells";
import { EVENT_ALIAS, type FeedPlan } from "./feed-pipeline";
import type { Decode, RowObject, RowValue } from "./result";
import { IsDocument } from "./guards";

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

/** What a poll asks for `plan` over `target`. */
export function RequestOf(
  plan: FeedPlan,
  target: FeedTarget,
  limit: number,
  intervalMs: number,
): PollRequest {
  return {
    table: target.table,
    instance: target.instance === CROSS_INSTANCE ? undefined : target.instance,
    limit,
    intervalMs,
    alias: EVENT_ALIAS,
    old: plan.old,
    new: plan.new,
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

/** A side's `{doc, matched}`. */
function SideOf(
  row: Row,
  column: string,
  decode: Decode,
): LoggedSide | undefined {
  const side = decode(row.get(column));
  if (side === null) {
    return undefined;
  }
  if (!IsDocument(side)) {
    throw new Error(`A change feed's ${column} is not a document`);
  }
  const document: RowObject = side;
  return { doc: document.doc ?? null, matched: document.matched === true };
}

function EventOf(row: Row, decode: Decode): LoggedEvent {
  return {
    seq: UnsignedOf(row, "seq"),
    op: OperationOf(row),
    old: SideOf(row, "old_side", decode),
    new: SideOf(row, "new_side", decode),
  };
}

/** Reads a poll's rows: one says where the log stands and holds no event when there is none to read. */
export function ReadPoll(rows: readonly Row[], decode: Decode): PolledRows {
  return {
    head: StateOf(rows),
    scanned: rows
      .filter((row) => row.get("seq") !== null)
      .map((row) => EventOf(row, decode)),
  };
}
