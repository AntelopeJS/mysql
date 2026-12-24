import type { Duplex } from "node:stream";

import { Logger } from "../logger";

/** How long a server has to close its side of connections that end, before they are cut. */
const CLOSE_LIMIT_MS = 5000;

/**
 * Settles once sockets that are ending have closed, which waits for the server to close its side.
 * At the limit it destroys the ones still open and settles, whether they tell of their end or not,
 * so nothing the server leaves undone holds the caller up for longer.
 */
export async function Closed(
  sockets: Iterable<Duplex>,
  limitMs = CLOSE_LIMIT_MS,
): Promise<void> {
  const open = Array.from(sockets).filter((socket) => !socket.closed);
  const closed = open.map(
    (socket) =>
      new Promise<void>((resolve) => {
        socket.once("close", () => resolve());
      }),
  );
  const { promise: cut, resolve: giveUp } = Promise.withResolvers<void>();
  const limit = setTimeout(() => {
    const late = open.filter((socket) => !socket.closed);
    for (const socket of late) {
      socket.destroy();
    }
    Logger.Warn(
      `the server had not closed its side of a pool's connections ${limitMs} ms after they ended, so the module cut them: ${late.length}`,
    );
    giveUp();
  }, limitMs);
  await Promise.race([Promise.all(closed), cut]);
  clearTimeout(limit);
}
