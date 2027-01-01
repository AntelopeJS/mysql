import type { Row } from "../driver";
import type { Sql, SqlValue } from "../statement";
import type { SqlType } from "../implementations/database/types";
import type { TableName } from "./names";

/** What happened to a row, spelled as the interface's `Changes<T>.changeType`. */
export type ChangeOperation = "added" | "modified" | "removed";

/** A stored column a trigger writes into a row's image, as the type it holds. */
export interface CapturedColumn {
  readonly name: string;
  readonly type: SqlType;
}

/** What one of a table's triggers runs for each row an operation writes. */
export interface TriggerBody {
  readonly operation: ChangeOperation;
  readonly body: Sql;
}

/** What a feed asks one poll for: the events of one table it has not read yet. */
export interface PollRequest {
  readonly table: TableName;
  /** The stored instance the feed is scoped to; absent for a feed over every instance. */
  readonly instance?: string;
  readonly limit: number;
  /** The configured `changePollIntervalMs`, for a read of the log a poll need not repeat each time. */
  readonly intervalMs: number;
  /** The alias the polled log row is read at, which `old` and `new` read its images through. */
  readonly alias: string;
  /** Each side as one JSON column, `{doc, matched}`: SQL NULL where the event is not delivered or has no such side. */
  readonly old: Sql;
  readonly new: Sql;
}

/** What one poll answered, but for the events themselves. */
export interface PollAnswer {
  /** The answer's first row, for the columns that say where the log stands. */
  readonly head: Row;
  /** The highest `seq` the poll scanned; absent when it scanned none. */
  readonly last?: bigint;
  /** Whether the poll scanned as many rows as it may, so more may wait. */
  readonly full: boolean;
}

/** The range of `seq` a lapsed feed was promised and cannot be given, as the rejection names it. */
export interface FeedGap {
  readonly from: bigint;
  readonly to: bigint;
}

/** Why a feed cannot go on: its log is another one than it opened on, or events went before it read them. */
export type FeedLoss =
  | { readonly reason: "restarted"; readonly because: string }
  | { readonly reason: "lapsed"; readonly gap: FeedGap };

/**
 * Where a feed stands in the log: which rows it has read, and so which its next poll asks for. It
 * runs nothing, so every way a feed can miss an event is stated without a server.
 */
export interface FeedPosition {
  /** The `seq` at and below which nothing is left to read. */
  readonly watermark: bigint;
  /**
   * The statement of the next poll: rows of `seq`, `op`, `old_side` and `new_side` in `seq` order,
   * beside the columns {@link FeedPosition.record} reads; one row whose `seq` is SQL NULL when there
   * is no event. One statement reads it all, so the events and the log's state agree.
   */
  poll(request: PollRequest): Sql;
  /** Takes in what that poll answered: moves past its events, or says why the feed must end. */
  record(answer: PollAnswer): FeedLoss | undefined;
}

/** Triggers whose bodies name each column they log, so convergence swaps them when the columns change. */
export interface ColumnTriggers {
  readonly kind: "perColumn";
  /**
   * The bodies of the three triggers that log a table's writes. An image is a JSON object of
   * `columns`, a JSON-backed column boxed so its SQL NULL stays apart from a JSON null, as a value
   * where the image has room for it and as its text where the column nests to the depth limit, and
   * an update that leaves every column as it was logs nothing.
   */
  bodies(
    table: string,
    columns: readonly CapturedColumn[],
  ): readonly TriggerBody[];
  create(name: string, table: string, trigger: TriggerBody): Sql;
  drop(name: string): Sql;
  /**
   * What to tell the caller when the server refused to create a trigger for want of a privilege or
   * a server setting, naming the cause and every remedy; `undefined` for any other failure.
   */
  refusal(error: Error): string | undefined;
  /** Holds a table against every other session, so no write runs while its triggers change. */
  lock(table: string): Sql;
  readonly unlock: Sql;
  /**
   * The type an image logs a column as, from the type the catalog reports for it; `undefined` for a
   * type the module never gives a column it stores.
   */
  loggedType(columnType: string): SqlType | undefined;
}

/** Triggers that log whatever columns a row has, so a table keeps the ones its first feed installed. */
interface RowTriggers {
  readonly kind: "wholeRow";
  /** Installs a table's triggers; run again, they leave the table as it was. */
  install(table: TableName): readonly Sql[];
}

/**
 * The statements that `list` the session's warnings, `clear` them and `count` them. A warning
 * `list` answers counts as {@link CommonCapture.tooDeep} or {@link CommonCapture.cutAggregate} by
 * its `Code` as an `errno`. The engine keeps a warning listed through every later statement that
 * reads no table, so `clear` reads one that every account can read, and `count` answers the last
 * statement's warnings and errors under `warnings`.
 */
interface WarningsSyntax {
  readonly list: Sql;
  readonly clear: Sql;
  readonly count: Sql;
  /**
   * The statement a cursor streams for `statement`, which fails at its first row, before the
   * server sends any, where computing its rows raised more than `tolerated` warnings, and answers
   * every row of `statement` in its order otherwise, with one column more that no decoder reads.
   */
  checked(statement: Sql, tolerated: number): Sql;
  /** Whether a statement {@link WarningsSyntax.checked} wrote may have failed at that check. */
  checkFailed(error: Error): boolean;
}

/** What every engine's change log has: its objects, the triggers that fill it and a feed's place in it. */
interface CommonCapture {
  /** The table that holds one row per captured write. */
  readonly log: TableName;
  /**
   * Creates the log and what the module keeps beside it where absent, and writes the log's birth
   * row where it has none. An engine that gives a log an identity names one it creates `logId`.
   */
  bootstrap(logId: string): readonly Sql[];
  /** Writes the log's birth row where it has none, as an emptied log has not. */
  readonly birth: Sql;
  /** One row: where the log stands, for a feed that opens there. */
  readonly opening: Sql;
  /** The position of a feed that opened as {@link CommonCapture.opening} answered. */
  position(opened: Row): FeedPosition;
  readonly triggers: ColumnTriggers | RowTriggers;
  /** Whether a statement failed because a JSON document it built nests deeper than the engine allows. */
  tooDeep(error: Error): boolean;
  /**
   * Whether the engine cut an aggregate of the statement short at `max_allowed_packet`, which it
   * lists among {@link CommonCapture.warnings} `list` rather than failing the statement.
   */
  cutAggregate(error: Error): boolean;
  /**
   * How a read learns the warnings of its statement, on an engine that answers SQL NULL for a JSON
   * document nested deeper than it allows rather than failing; `undefined` where such a statement
   * fails.
   */
  readonly warnings?: WarningsSyntax;
  /** A JSON-backed member of an image, as its JSON value: SQL NULL where the column held SQL NULL. */
  unbox(member: Sql): Sql;
}

/** Where a log stands and whose rows are new, which one read answers for every feed of a process. */
export interface StandingSyntax {
  /**
   * One row: `epoch`, the `frontier` (the highest `seq` handed out) and `pending`, whether a
   * committed row still waits for its number. The epoch, here and in a poll, is another one once
   * the log is created again, altered or emptied.
   */
  readonly frontier: Sql;
  /** The tables, as `tbl`, with a row numbered after `after`. */
  changedTables(after: bigint): Sql;
}

/**
 * The sequencer that numbers a log's rows once their transactions committed, so a `seq` below one a
 * feed has read never appears later. Every statement answers its columns under fixed aliases:
 * `next_seq`, `epoch`, `frontier`, `pending`, `id`, `tbl` and `through`.
 */
export interface NumberingSyntax extends StandingSyntax {
  /**
   * Locks the clock row and answers `next_seq` and `epoch`. Without `wait`, answers no row while
   * another session holds it, which is a sequencer pass already running.
   */
  lockClock(wait: boolean): Sql;
  /**
   * Answers the `id`s of up to `limit` rows still without a `seq`, in the order they were logged,
   * read as of one moment: the rows whose transactions had committed when the read began, without
   * waiting on any other transaction. A read that judged each row as it reached it could pass a
   * row whose transaction was still open, then take a later write of the same document, which
   * committed after that row's, and the two would be numbered out of order.
   */
  unsequenced(limit: number): Sql;
  /** Numbers the rows `ids`, in that order, from `first`, and stamps them with the time. */
  stamp(ids: readonly string[], first: bigint): Sql;
  /** Moves the clock past `count` numbers. */
  advance(count: number): Sql;
  /**
   * As `through`, the highest `seq` among the oldest `limit` numbered rows stamped more than
   * `retentionMs` ago; SQL NULL when there is none.
   */
  reapThrough(retentionMs: number, limit: number): Sql;
  /** Raises each table's reaped high-water to its highest `seq` at or below `through`. */
  raiseReaped(through: bigint): Sql;
  /** Deletes every numbered row at or below `through`. */
  reap(through: bigint): Sql;
}

/** A log whose rows get their `seq` from a sequencer, which also tells the feeds of new ones. */
export interface NumberedCapture extends CommonCapture {
  readonly numbering: NumberingSyntax;
  readonly standing?: undefined;
  readonly sharedPoll?: undefined;
}

/** The delete of the rows past their retention, under a lock every reaping process takes in turn. */
interface ReaperSyntax {
  /** Takes the lock without waiting; answers one row with `acquired` 1 or 0. */
  readonly acquire: Sql;
  readonly release: Sql;
  /** Deletes the rows logged more than `retentionMs` ago, and records the highest `seq` that went. */
  reap(retentionMs: number): Sql;
  /** The most rows one {@link ReaperSyntax.reap} deletes; absent where it deletes them all. */
  readonly batch?: number;
}

/**
 * A log whose rows draw their `seq` as they are written, before their transactions commit, on an
 * engine that says which transactions a read saw and tells its listeners of each commit.
 */
export interface AnnouncedCapture extends CommonCapture {
  readonly numbering?: undefined;
  /** The channel a commit that logged rows is announced on, each table named as `TableLabel` does. */
  readonly channel: string;
  /**
   * How a process learns whose rows are new, on an engine whose announcement names no table and
   * follows every commit, of this process or another, and whose rows commit in `seq` order. Its
   * feeds then read the log when it says so, and on their own only as rarely as those of a numbered
   * log. Absent elsewhere: an announcement naming no table wakes every feed.
   */
  readonly standing?: StandingSyntax;
  /**
   * One statement that answers several polls as of one moment, on an engine where planning a poll
   * costs more than running it. The polls have the text of `poll` and differ in their values, which
   * `asked` holds for each, no two alike. The rows of one keep their order and hold its place in
   * `asked`, from 1, as `place`, and as `spent_ms` how long the statement had run when it had read
   * them. Absent where each poll is a statement of its own.
   */
  readonly sharedPoll?: (
    poll: Sql,
    asked: readonly (readonly SqlValue[])[],
  ) => Sql;
  readonly reaper: ReaperSyntax;
}

export type CaptureSyntax = NumberedCapture | AnnouncedCapture;
