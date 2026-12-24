import type { Heard } from "../../../driver";
import type { Client } from "./client";
import { Run } from "./requests";

/**
 * The lowest `rowversion` an open transaction holds, or the next one. It moves as soon as a
 * transaction that logged a row ends, and asking for it reads no table.
 */
const FRONTIER = {
  sql: "SELECT CAST(MIN_ACTIVE_ROWVERSION() AS bigint) AS frontier",
  args: [],
};

/** A wait for the server that would outlast this many looks is given up, and the connection with it. */
const LOOKS_A_WAIT = 50;

/**
 * Tells `heard` that any table may have changed whenever a transaction that logged a row has ended,
 * whichever process ran it, and once more after each connection it had to open again. Answers what
 * stops it, once the server was asked for the first time.
 */
export async function Watch(
  open: () => Promise<Client>,
  intervalMs: number,
  heard: Heard,
): Promise<() => Promise<void>> {
  let client: Client | undefined;
  let seen: unknown;
  let looking: Promise<void> | undefined;
  let isStopped = false;

  const look = async () => {
    try {
      client ??= await open();
      const { rows } = await Run(client.native, FRONTIER, {
        timeoutMs: intervalMs * LOOKS_A_WAIT,
      });
      const frontier = rows[0]?.get("frontier");
      if (frontier !== seen) {
        seen = frontier;
        heard();
      }
    } catch {
      client?.close();
      client = undefined;
      seen = undefined;
    }
  };
  const start = () => {
    looking ??= look().finally(() => {
      looking = undefined;
    });
    return looking;
  };

  await start();
  const timer = setInterval(() => {
    if (!isStopped) {
      void start();
    }
  }, intervalMs);
  timer.unref();
  return async () => {
    isStopped = true;
    clearInterval(timer);
    await looking;
    client?.close();
  };
}
