import type { Heard } from "../../../driver";
import { IsBusy } from "../errors";
import type { Handle } from "./handle";

/** How many times an interval the counter is read: it costs microseconds, and two halve how late a commit is told. */
const LOOKS_AN_INTERVAL = 2;

/**
 * Tells `heard` that any table may have changed whenever another connection has committed to the
 * file, which a counter of the file says without a read of any table. Answers what stops it. Where the
 * counter cannot be read, the read of the feed that is told says why.
 */
export function Watch(
  handle: Handle,
  intervalMs: number,
  heard: Heard,
): () => void {
  let seen: number | undefined;
  const timer = setInterval(() => {
    try {
      const version = handle.dataVersion();
      if (version === seen) {
        return;
      }
      seen = version;
    } catch (error) {
      if (error instanceof Error && IsBusy(error)) {
        return;
      }
    }
    heard();
  }, intervalMs / LOOKS_AN_INTERVAL);
  timer.unref();
  return () => clearInterval(timer);
}
