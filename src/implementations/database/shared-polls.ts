import type { Dialect } from "../../dialect";
import type { AnnouncedCapture } from "../../dialect/capture";
import { UnsignedOf } from "../../dialect/log-cells";
import { Bind, type Bound, type Sql, type SqlValue } from "../../statement";
import { GetDialect, IsUnacquired, Read, type Row } from "../../connection";
import type { FeedPlan } from "./feed-pipeline";

/** The most polls one statement answers, which bounds how long the first feed waits for the last. */
const LARGEST_SHARE = 50;

/** The most events one statement answers, as many as ten polls of the default batch size. */
const LARGEST_ANSWER = 2560;

/**
 * How long a shared statement may run before the feeds that slowed it read alone: about as long as
 * its polls would take the server one by one, where planning each costs a few milliseconds.
 */
const SLOW_SHARE_MS = 100;

/**
 * How many full batches in a row a feed reads in shared statements, which read few events for each
 * feed. One that has more to read goes on alone, in batches of the configured size.
 */
const SHARED_BATCHES = 5;

/** How long a feed that failed or slowed a shared statement reads alone. */
const APART_MS = 60_000;

/** What the statements a feed shared say of whether it may share the next. */
export interface Sharing {
  /** Until when the feed reads alone, by `performance.now()`. */
  apartUntil: number;
  /** Whether its last shared statement failed though each poll in it could then be read alone. */
  isSuspect: boolean;
}

/** A poll one feed asked for, and how its read is answered. */
interface Asked {
  readonly sharing: Sharing;
  readonly poll: Sql;
  readonly bound: Bound;
  readonly dialect: Dialect;
  readonly answer: (rows: Row[] | Promise<Row[]>) => void;
}

/** One poll, and every feed that asked for just that: the same text with the same values. */
interface SamePoll {
  readonly values: readonly SqlValue[];
  readonly askers: Asked[];
}

type ShareSyntax = NonNullable<AnnouncedCapture["sharedPoll"]>;

let waiting: Asked[] = [];

/**
 * Whether a poll of the feed may share a statement with those of others. One that reads a table, or
 * reads on through a long backlog, can cost far more than theirs, and they would wait for it.
 */
export function MayShare(
  { capture }: Dialect,
  { readsTable }: FeedPlan,
  fullBatches: number,
): boolean {
  return (
    capture.sharedPoll !== undefined &&
    fullBatches <= SHARED_BATCHES &&
    !readsTable
  );
}

function IsApart({ apartUntil }: Sharing): boolean {
  return performance.now() < apartUntil;
}

/**
 * The most events the next poll of a feed may read while `feeds` feeds are open: a part of what one
 * statement answers, and no bound for a feed that reads alone.
 */
export function SharedLimit(sharing: Sharing, feeds: number): number {
  return IsApart(sharing)
    ? Infinity
    : Math.floor(LARGEST_ANSWER / Math.min(Math.max(feeds, 1), LARGEST_SHARE));
}

function KeepApart(sharing: Sharing): void {
  sharing.apartUntil = performance.now() + APART_MS;
}

/**
 * Takes in that a statement failed that no poll in it can be blamed for. A lost connection fails one
 * so, and the next is fine; two in a row say that these polls cannot be read together.
 */
function Suspect(sharing: Sharing): void {
  if (sharing.isSuspect) {
    KeepApart(sharing);
  }
  sharing.isSuspect = !sharing.isSuspect;
}

function KeyOf(values: readonly SqlValue[]): string {
  return JSON.stringify(
    values.map((value) => (value === null ? null : String(value))),
  );
}

/** The polls of one text, by the values each binds. */
interface SameText {
  readonly text: string;
  readonly polls: Map<string, SamePoll>;
}

/**
 * The polls that differ, each beside the feeds that ask for it, by the text they share. The texts
 * are found by their length and then compared, which costs a sixth of hashing thousands of
 * characters for every feed.
 */
function Grouped(asked: readonly Asked[]): SamePoll[][] {
  const byLength = new Map<number, SameText[]>();
  const groups: SameText[] = [];
  for (const each of asked) {
    const { sql: text, args } = each.bound;
    const alike = byLength.get(text.length) ?? [];
    byLength.set(text.length, alike);
    let group = alike.find((known) => known.text === text);
    if (!group) {
      group = { text, polls: new Map() };
      alike.push(group);
      groups.push(group);
    }
    const key = KeyOf(args);
    const same = group.polls.get(key) ?? { values: args, askers: [] };
    group.polls.set(key, same);
    same.askers.push(each);
  }
  return groups.map(({ polls }) => [...polls.values()]);
}

function Answer({ askers }: SamePoll, rows: Row[]): void {
  for (const { answer } of askers) {
    answer(rows);
  }
}

/**
 * Reads one feed's poll as a statement of its own, and answers whether it could. A feed whose poll
 * the server refuses would fail every statement it shares.
 */
async function ReadAlone({
  sharing,
  poll,
  dialect,
  answer,
}: Asked): Promise<boolean> {
  const reading = Read(poll);
  answer(reading);
  try {
    await reading;
    return true;
  } catch (err) {
    if (
      err instanceof Error &&
      dialect.errors.classify(err).kind !== "connection"
    ) {
      KeepApart(sharing);
    }
    return false;
  }
}

/**
 * Hands each poll the rows that are its own. The statement reads the polls one after another, so
 * where it ran too long, the feeds of each poll that added more than an even part of the time it had
 * read alone from then on.
 */
function HandOut(share: readonly SamePoll[], rows: readonly Row[]): void {
  const answers = share.map((): Row[] => []);
  for (const row of rows) {
    answers[Number(UnsignedOf(row, "place")) - 1].push(row);
  }
  const ends = answers.map(([first]) => Number(first?.get("spent_ms")));
  const isSlow = Math.max(...ends) > SLOW_SHARE_MS;
  for (const [index, poll] of share.entries()) {
    const spent = ends[index] - (ends[index - 1] ?? 0);
    if (isSlow && spent > SLOW_SHARE_MS / share.length) {
      for (const { sharing } of poll.askers) {
        KeepApart(sharing);
      }
    }
    Answer(poll, answers[index]);
  }
}

/**
 * Reads the polls of `share` as one statement. When it fails, one of them may be why and nothing
 * says which, so each feed then reads alone, and only a feed whose own poll fails sees a failure.
 */
async function ReadShare(
  share: readonly SamePoll[],
  together: ShareSyntax,
): Promise<void> {
  const askers = share.flatMap((same) => same.askers);
  const [first] = askers;
  if (askers.length === 1) {
    await ReadAlone(first);
    return;
  }
  try {
    if (share.length === 1) {
      Answer(share[0], await Read(first.poll));
    } else {
      const asked = share.map(({ values }) => values);
      HandOut(share, await Read(together(first.poll, asked)));
    }
    for (const { sharing } of askers) {
      sharing.isSuspect = false;
    }
  } catch (err) {
    if (err instanceof Error && IsUnacquired(err)) {
      for (const { answer } of askers) {
        answer(Promise.reject(err));
      }
      return;
    }
    const answered = await Promise.all(askers.map(ReadAlone));
    if (answered.every(Boolean)) {
      for (const { sharing } of askers) {
        Suspect(sharing);
      }
    }
  }
}

/** Reads what every feed asked for since the last flush, in as few statements as hold it. */
function Flush(together: ShareSyntax): void {
  const asked = waiting;
  waiting = [];
  for (const polls of Grouped(asked)) {
    for (let start = 0; start < polls.length; start += LARGEST_SHARE) {
      void ReadShare(polls.slice(start, start + LARGEST_SHARE), together);
    }
  }
}

/**
 * Reads a feed's poll. On an engine that can, the polls asked for in one turn of the event loop, as
 * the feeds that one change woke ask for theirs, are read as one statement wherever their texts are
 * the same: each feed gets the rows its own statement would have answered at that moment. Without
 * `sharing`, the poll is a statement of its own.
 */
export function ReadPollOf(poll: Sql, sharing?: Sharing): Promise<Row[]> {
  const dialect = GetDialect();
  const { sharedPoll } = dialect.capture;
  if (!sharedPoll || !sharing) {
    return Read(poll);
  }
  return new Promise((answer) => {
    const bound = Bind(poll, dialect.spelling);
    const asked: Asked = { sharing, poll, bound, dialect, answer };
    if (IsApart(sharing)) {
      void ReadAlone(asked);
      return;
    }
    if (waiting.length === 0) {
      setImmediate(Flush, sharedPoll);
    }
    waiting.push(asked);
  });
}
