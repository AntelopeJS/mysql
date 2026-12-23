import type { Row } from "../../driver";
import {
  Settled,
  type Sql,
  ident,
  int,
  join,
  param,
  sql,
} from "../../statement";
import type {
  FeedLoss,
  FeedPosition,
  PollAnswer,
  PollRequest,
} from "../capture";
import { OptionalUnsignedOf, TextOf } from "../log-cells";
import { SPELLING } from "./spelling";
import {
  BIRTH_SEQ,
  HIGH_WATER,
  INSTANCE,
  LOG,
  OPERATION,
  REAPED,
  SCHEMA,
  SEQ,
  STARTED_AT,
  TABLE,
  TXID,
} from "./change-log";

const RESTARTED =
  "the PostgreSQL server restarted, and the change log does not survive a restart, so every event it had not read is lost";

const EMPTIED =
  "the change log was emptied, as PostgreSQL empties it when it recovers from the crash of one of its processes, so every event it had not read is lost";

const NEWEST_SEQ = sql`(SELECT max(${SEQ}) FROM ${LOG})`;

/**
 * Where the server's transactions and the log stand in one statement's snapshot, with `newest_seq`
 * only on request.
 *
 * The change triggers run after the write they log, so a transaction holds its id before it draws a
 * `seq`: every writer of a visible `seq` or a lower one is older than `next_xid`. A snapshot's own
 * `xmax` is no such bound, because it follows the latest transaction to have completed and an open
 * one can be above it. `age` counts from the server's next id. The `xmin` of the reaper's one row
 * identifies its latest pass.
 */
function Standing(withNewest: boolean): Sql {
  return sql`SELECT pg_postmaster_start_time()::text AS started_at,
  (SELECT b.${INSTANCE} FROM ${LOG} AS b WHERE b.${SEQ} = ${BIRTH_SEQ}) AS birth,
  (SELECT r.${HIGH_WATER} FROM ${REAPED} AS r WHERE r.${STARTED_AT} = pg_postmaster_start_time()) AS high_water,
  (SELECT r.xmin::text FROM ${REAPED} AS r) AS reaper_pass,
  pg_current_snapshot()::text AS snapshot,
  pg_snapshot_xmax(pg_current_snapshot())::text::bigint + age(pg_snapshot_xmax(pg_current_snapshot())::xid) AS next_xid,
  ${withNewest ? NEWEST_SEQ : sql`NULL::bigint`} AS newest_seq`;
}

export const OPENING = Settled(Standing(true), SPELLING);
const RESTING = Settled(Standing(false), SPELLING);

/** The rows one poll read: all its snapshot sees, or those up to `through` when its batch was full. */
interface ReadRows {
  readonly snapshot: string;
  readonly through?: bigint;
}

/**
 * A `seq` the feed has read up to, the first transaction id not yet assigned at that time, and how
 * many transactions below that id were open when the feed last read up to the `seq`.
 */
interface Fence {
  readonly seq: bigint;
  readonly xid: bigint;
  readonly open: bigint;
}

/** Whether a log row is in none of the rows `read` holds. */
function Unread(log: Sql, read: readonly ReadRows[]): Sql {
  const conditions = read.map(({ snapshot, through }) => {
    const visible = sql`pg_visible_in_snapshot(${log}.${TXID}, ${param(snapshot)}::pg_snapshot)`;
    return through === undefined
      ? sql`NOT ${visible}`
      : sql`NOT (${log}.${SEQ} <= ${param(through.toString())}::bigint AND ${visible})`;
  });
  return join(conditions, sql` AND `);
}

/** Selects the events a feed asks for, before the bounds its position sets. */
function Events(request: PollRequest): Sql {
  const ev = ident(request.alias);
  const scope =
    request.instance === undefined
      ? sql``
      : sql` AND ${ev}.${INSTANCE} = ${param(request.instance)}`;
  return Settled(
    sql`SELECT ${ev}.${SEQ} AS seq, ${ev}.${OPERATION} AS op, ${request.old} AS old_side, ${request.new} AS new_side
  FROM ${LOG} AS ${ev}
  WHERE ${ev}.${SCHEMA} = ${param(request.table.namespace ?? "")} AND ${ev}.${TABLE} = ${param(request.table.table)}${scope}`,
    SPELLING,
  );
}

/** Counts the transactions below `xid` still open; ids from the snapshot's `xmax` on count as open. */
function OpenBelow(snapshot: string, xid: bigint): bigint {
  const [, xmax, listed] = snapshot.split(":");
  const open = listed.split(",").filter((id) => id !== "" && BigInt(id) < xid);
  const unlisted = xid - BigInt(xmax);
  return BigInt(open.length) + (unlisted > 0n ? unlisted : 0n);
}

/**
 * A feed's position in a log whose rows draw their `seq` before their transactions commit, so a
 * lower one can appear after a higher one was read.
 *
 * No unread event can be at or below the watermark. Above it, the snapshots of the earlier polls tell
 * the read rows from the ones a transaction committed later under a lower `seq`. The watermark only
 * bounds the scan: it moves to a `seq` once every transaction that could write below it has ended.
 */
export class SnapshotPosition implements FeedPosition {
  #watermark: bigint;
  #read: readonly ReadRows[] = [];
  #fence?: Fence;
  #reaperPass: ReturnType<Row["get"]>;
  /** The last request a poll was made for, beside the part of its statement that every poll of it repeats. */
  #asked?: { readonly request: PollRequest; readonly events: Sql };
  /** When a poll next reads the log's newest `seq`, which costs more than the rest of the poll's state. */
  #fenceDueAt = 0;
  /** What {@link SnapshotPosition.#fenceDueAt} becomes once the poll in flight is recorded. */
  #nextFenceAt = 0;
  readonly #startedAt: string;
  readonly #birth: string;

  public constructor(opened: Row) {
    this.#startedAt = TextOf(opened, "started_at");
    this.#birth = TextOf(opened, "birth");
    this.#watermark = OptionalUnsignedOf(opened, "high_water") ?? 0n;
    this.#advance(opened, undefined);
  }

  public get watermark(): bigint {
    return this.#watermark;
  }

  /**
   * Two events of one row keep their order: a snapshot that sees the later writer also sees the
   * earlier one, whose lock it waited for.
   */
  public poll(request: PollRequest): Sql {
    const now = performance.now();
    const isFenceDue = now >= this.#fenceDueAt;
    this.#nextFenceAt = isFenceDue
      ? now + request.intervalMs
      : this.#fenceDueAt;
    if (request !== this.#asked?.request) {
      this.#asked = { request, events: Events(request) };
    }
    const ev = ident(request.alias);
    const events = sql`${this.#asked.events} AND ${ev}.${SEQ} > ${param(this.#watermark.toString())}::bigint AND ${Unread(ev, this.#read)}
  ORDER BY ${ev}.${SEQ} LIMIT ${int(request.limit)}`;
    return sql`SELECT * FROM (${isFenceDue ? OPENING : RESTING}) AS c LEFT JOIN (${events}) AS e ON true ORDER BY e.seq`;
  }

  public record({ head, last, full }: PollAnswer): FeedLoss | undefined {
    if (head.get("started_at") !== this.#startedAt) {
      return { reason: "restarted", because: RESTARTED };
    }
    if (head.get("birth") !== this.#birth) {
      return { reason: "restarted", because: EMPTIED };
    }
    const reaped = OptionalUnsignedOf(head, "high_water");
    if (reaped !== undefined && this.#canHaveLost(head, reaped)) {
      const gap = { from: this.#watermark + 1n, to: reaped };
      return { reason: "lapsed", gap };
    }
    this.#advance(head, full ? last : undefined, last);
    this.#fenceDueAt = this.#nextFenceAt;
    return undefined;
  }

  /**
   * Whether the reaper, whose highest deleted `seq` is `reaped`, can have deleted an event before the
   * feed read it. It cannot have when it has not run since the feed last read everything, nor when
   * every transaction that could still commit an event that low is open.
   */
  #canHaveLost(head: Row, reaped: bigint): boolean {
    if (
      reaped <= this.#watermark ||
      head.get("reaper_pass") === this.#reaperPass
    ) {
      return false;
    }
    const fence = this.#fence;
    return (
      !fence ||
      reaped > fence.seq ||
      OpenBelow(TextOf(head, "snapshot"), fence.xid) < fence.open
    );
  }

  /**
   * Records the rows a statement read, those up to `through` or all of them, then moves the watermark
   * as far as its snapshot proves safe. `last` is the highest `seq` it read, if it read any.
   */
  #advance(head: Row, through: bigint | undefined, last?: bigint): void {
    const snapshot = TextOf(head, "snapshot");
    if (through === undefined) {
      this.#read = [{ snapshot }];
      this.#reaperPass = head.get("reaper_pass");
    } else {
      this.#read = [
        ...this.#read.filter(
          (rows) => rows.through === undefined || rows.through > through,
        ),
        { snapshot, through },
      ];
    }
    const fence = this.#fence;
    if (fence && (through === undefined || fence.seq <= through)) {
      this.#passOrFence(fence.seq, fence.xid, snapshot);
    }
    const newest =
      through ?? OptionalUnsignedOf(head, "newest_seq") ?? last ?? 0n;
    const nextXid = OptionalUnsignedOf(head, "next_xid");
    if (!this.#fence && nextXid !== undefined && newest > this.#watermark) {
      this.#passOrFence(newest, nextXid, snapshot);
    }
    this.#read = this.#read.filter(
      (rows) => rows.through === undefined || rows.through > this.#watermark,
    );
  }

  /** Moves the watermark to `seq` if every writer below it has ended, else leaves a fence there. */
  #passOrFence(seq: bigint, xid: bigint, snapshot: string): void {
    const open = OpenBelow(snapshot, xid);
    if (open > 0n) {
      this.#fence = { seq, xid, open };
      return;
    }
    this.#fence = undefined;
    if (seq > this.#watermark) {
      this.#watermark = seq;
    }
  }
}
