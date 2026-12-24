import type { Duplex } from "node:stream";

/** How long a server has to close its side of connections that end, before they are cut. */
const CLOSE_LIMIT_MS = 5000;

/**
 * Settles once sockets that are ending have closed, which waits for the server to close its side.
 * At the limit it destroys the ones still open, tells `late` and settles, whether they tell of their
 * end or not, so nothing the server leaves undone holds the caller up for longer. The probe loads
 * this file where the module's logger is not installed, so what is said of it is up to the caller.
 */
export async function Closed(
  sockets: Iterable<Duplex>,
  late: (error: Error) => void,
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
    const left = open.filter((socket) => !socket.closed);
    for (const socket of left) {
      socket.destroy();
    }
    late(
      new Error(
        `the server had not closed its side ${limitMs} ms after the connection ended, so the module cut it (${left.length} in all)`,
      ),
    );
    giveUp();
  }, limitMs);
  await Promise.race([Promise.all(closed), cut]);
  clearTimeout(limit);
}
