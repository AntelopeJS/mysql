import { Logger } from "../../logger";
import { GetOptions } from "../../config";
import type { StandingSyntax } from "../../dialect/capture";
import {
  GetDialect,
  Listen,
  OnDedicatedConnection,
  Read,
  RegisterBeforeDisconnect,
} from "../../connection";
import type { ConvergenceSession } from "./locks";
import { type Frontier, ReadFrontier, Sequence } from "./sequencer";

/** Releases one feed's wait, or remembers the wakeup for a feed that is not waiting. */
type Wake = () => void;

const TICK_FAILED =
  "the change clock could not read the change log; feeds of this process see writes late until it can";

const TICK_RECOVERED = "the change clock reads the change log again";

/** The feeds waiting on each physical table, by its `TableLabel`. */
const subscribers = new Map<string, Set<Wake>>();

let timer: NodeJS.Timeout | undefined;
let ticking: Promise<void> | undefined;

/** Stops the process's one listener, on an engine that announces changes; it outlives the feeds that asked for it. */
let listening: Promise<() => Promise<void>> | undefined;
let isAgain = false;
let isFailing = false;

/** The frontier the last tick saw; the tick after it wakes the tables numbered past it. */
let seen: Frontier | undefined;

function WakeAll(): void {
  for (const wakes of subscribers.values()) {
    for (const wake of wakes) {
      wake();
    }
  }
}

function WakeTable(table: string): void {
  for (const wake of subscribers.get(table) ?? []) {
    wake();
  }
}

/**
 * Wakes the feeds of every table numbered since the last tick. A first tick, or one that finds the
 * log recreated, wakes every feed instead, since it cannot say what moved.
 */
async function Announce(
  session: Pick<ConvergenceSession, "read">,
  standing: StandingSyntax,
  frontier: Frontier,
): Promise<void> {
  const previous = seen;
  seen = frontier;
  if (!previous || previous.epoch !== frontier.epoch) {
    WakeAll();
    return;
  }
  if (frontier.frontier <= previous.frontier) {
    return;
  }
  const rows = await session.read(standing.changedTables(previous.frontier));
  for (const row of rows) {
    WakeTable(String(row.get("tbl")));
  }
}

/** One look at the log: number what committed if anything waits, then wake whoever it concerns. */
async function Look(session: ConvergenceSession): Promise<void> {
  const { numbering } = GetDialect().capture;
  if (!numbering) {
    return;
  }
  let frontier = await ReadFrontier(session, numbering);
  if (frontier.pending) {
    await Sequence(session, numbering, "skip");
    frontier = await ReadFrontier(session, numbering);
  }
  await Announce(session, numbering, frontier);
}

/**
 * One look at the log after a commit this process was told of: wake whoever it concerns. A look that
 * fails has lost what it was told of, so every feed reads the log itself.
 */
async function LookWhenTold(standing: StandingSyntax): Promise<void> {
  const session = { read: Read };
  try {
    await Announce(session, standing, await ReadFrontier(session, standing));
  } catch (err) {
    WakeAll();
    throw err;
  }
}

function LookOnce(): Promise<void> {
  const { standing } = GetDialect().capture;
  return standing ? LookWhenTold(standing) : OnDedicatedConnection(Look);
}

function ReportRecovered(): void {
  if (isFailing) {
    isFailing = false;
    Logger.Info(TICK_RECOVERED);
  }
}

/** Looks until nothing asks for another. After a look that failed, the next one starts over and wakes every feed. */
async function Looks(): Promise<void> {
  try {
    do {
      isAgain = false;
      await LookOnce();
    } while (isAgain && subscribers.size > 0);
    ReportRecovered();
  } catch (err) {
    seen = undefined;
    if (!isFailing) {
      isFailing = true;
      Logger.Warn(TICK_FAILED, err);
    }
  }
}

/**
 * One tick, never two at once. A nudge that lands while a tick runs makes it look again once it is
 * done, since its write may have committed after the look started.
 */
function Tick(): Promise<void> {
  if (ticking) {
    isAgain = true;
    return ticking;
  }
  const started = Looks().finally(() => {
    ticking = undefined;
  });
  ticking = started;
  return started;
}

function StartClock(): void {
  if (timer) {
    return;
  }
  seen = undefined;
  const started = setInterval(() => {
    void Tick();
  }, GetOptions().changePollIntervalMs);
  started.unref();
  timer = started;
}

function Heard(table?: string): void {
  if (subscribers.size === 0) {
    return;
  }
  if (table !== undefined) {
    WakeTable(table);
  } else if (GetDialect().capture.standing) {
    void Tick();
  } else {
    WakeAll();
  }
}

/** Starts whatever tells this process of new log rows: the engine's announcements, or the clock where it makes none. */
async function Start(): Promise<void> {
  const { capture } = GetDialect();
  if (capture.numbering) {
    StartClock();
    return;
  }
  listening ??= Listen(capture.channel, Heard);
  await listening;
}

/**
 * Stops the clock and the listener, forgets every subscriber, and settles once a tick still running has finished.
 * Registered to run before the pool ends, which is what lets that tick finish on an open pool.
 */
async function StopChangeLoop(): Promise<void> {
  if (timer) {
    clearInterval(timer);
    timer = undefined;
  }
  subscribers.clear();
  seen = undefined;
  isAgain = false;
  const listener = listening;
  listening = undefined;
  await ticking;
  const stop = await listener;
  await stop?.();
}

/**
 * Wakes `wake` whenever rows of `table` may have been logged, and answers the function that stops it.
 *
 * On an engine that announces changes, one connection per process listens from the first feed on, and
 * the answer waits for it, so no change after it goes unheard. Where an announcement names no table,
 * one look at the log then says which feeds it concerns. Elsewhere one clock per process runs
 * while a feed is subscribed. Each `changePollIntervalMs` it reads where the log stands, numbers the
 * rows that committed if any wait, and wakes the feeds of the tables those rows belong to: a few
 * statements per tick however many feeds are open, and the bound on how late a write from another
 * process is seen.
 */
export async function SubscribeToChanges(
  table: string,
  wake: Wake,
): Promise<() => void> {
  const wakes = subscribers.get(table) ?? new Set<Wake>();
  wakes.add(wake);
  subscribers.set(table, wakes);
  await Start();
  return () => {
    const current = subscribers.get(table);
    current?.delete(wake);
    if (current?.size === 0) {
      subscribers.delete(table);
    }
    if (subscribers.size === 0) {
      clearInterval(timer);
      timer = undefined;
      seen = undefined;
    }
  };
}

/**
 * Called after every write this process commits: ticks at once, so a feed of this process sees the
 * write without waiting for the interval. Nothing happens while the clock is not running.
 */
export function NudgeChanges(): void {
  if (timer) {
    void Tick();
  }
}

RegisterBeforeDisconnect(StopChangeLoop);
