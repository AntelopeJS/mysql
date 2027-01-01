import type { ResolvedOptions } from "../../config";
import type { Dialect } from "../../dialect";

/**
 * How long a feed waits for a wake before it reads the log anyway, where a look at the log wakes it
 * for every row of its table: this only bounds what a lost wake could cost. Where nothing looks at
 * the log for it, `changePollIntervalMs` sets this wait instead.
 */
const FALLBACK_WAIT_MS = 5000;

/** The feeds that rest between polls, by how long, and what gives up the one timer that wakes them. */
const resting = new Map<number, { wakes: Set<() => void>; stop: () => void }>();

function Ignore() {}

function FallbackWaitMs(
  { capture }: Dialect,
  { changePollIntervalMs }: ResolvedOptions,
  hasFailed: boolean,
): number {
  return capture.numbering || (capture.standing && !hasFailed)
    ? FALLBACK_WAIT_MS
    : changePollIntervalMs;
}

/** Calls `wake` after `waitMs`, and answers the function that gives the wait up. */
function After(waitMs: number, wake: () => void): () => void {
  const timer = setTimeout(wake, waitMs);
  timer.unref();
  return () => clearTimeout(timer);
}

/**
 * {@link After}, or sooner: when the first feed resting that long is due, all of them are, so one
 * statement answers their polls.
 */
function AfterTogether(waitMs: number, wake: () => void): () => void {
  const rest = resting.get(waitMs) ?? { wakes: new Set(), stop: Ignore };
  const { wakes } = rest;
  if (wakes.size === 0) {
    resting.set(waitMs, rest);
    rest.stop = After(waitMs, () => {
      resting.delete(waitMs);
      for (const each of wakes) {
        each();
      }
    });
  }
  wakes.add(wake);
  return () => {
    wakes.delete(wake);
    if (wakes.size === 0) {
      rest.stop();
    }
  };
}

/**
 * Calls `wake` once a feed with nothing to deliver is due to read the log anyway, and answers the
 * function that gives the wait up. `hasFailed` says whether the feed's last poll failed.
 */
export function Rest(
  dialect: Dialect,
  options: ResolvedOptions,
  hasFailed: boolean,
  wake: () => void,
): () => void {
  const waitMs = FallbackWaitMs(dialect, options, hasFailed);
  return dialect.capture.sharedPoll && !hasFailed
    ? AfterTogether(waitMs, wake)
    : After(waitMs, wake);
}
