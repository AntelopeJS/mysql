import { Socket } from "node:net";
import type { Duplex } from "node:stream";

import { type ClientBase, type ClientConfig, Pool } from "pg";

import type { ResolvedOptions } from "../../../config";
import type { Driver } from "../../../driver";
import { Logger } from "../../../logger";
import { Closed } from "../../sockets";
import { LONGEST_TIMER_MS } from "../../timers";
import { postgres } from "..";
import type { PostgresPoolSettings } from "../options";
import { CELLS } from "./cells";
import { Clients } from "./clients";
import { IdleClients, PostgresConnection } from "./connection";
import { ListenOn } from "./listener";

export { AssertUsable } from "./ssl";

/**
 * What every connection runs before its first use. The server reads both settings where a text with
 * no offset, or an ambiguous numeric date, is read as an instant.
 */
const SESSION_PIN = "SET TIME ZONE 'UTC'; SET DateStyle = 'ISO, MDY'";

/**
 * Has the session's process allocate and free one block of 1 MB. Until a process has freed a block of
 * more than 128 KB, glibc gives the memory above that back to the kernel after each statement, and
 * the next one takes it again a page at a time: 98 page faults for each event of a change feed.
 */
const KEEP_MEMORY = "SELECT length(repeat(' ', 1048576))";

function Pin(client: ClientBase) {
  return client.query(`${SESSION_PIN}; ${KEEP_MEMORY}`);
}

/**
 * Opens a `pg` pool and verifies the server is reachable.
 *
 * The pin runs in `onConnect`, after the project's own, so what that one sets cannot undo it, and a
 * connection either fails on is ended by the pool and never handed out. The pool gets an `error` listener before its first connection: it emits `error` for an idle
 * client whose connection died, and an `error` event with no listener ends the process. The pool
 * drops that client itself, so logging is the whole handling.
 *
 * `pg` counts a pool as ended once it asked each connection to end, so the driver waits for their
 * sockets itself, the listener's included: whoever ended the pool may then open another in its place.
 */
export async function Open({
  url,
  pool: settings,
  statementTimeoutMs,
}: ResolvedOptions<PostgresPoolSettings>): Promise<Driver> {
  const sockets = new Set<Duplex>();
  const config: ClientConfig = {
    connectionString: url,
    statement_timeout:
      statementTimeoutMs && Math.min(statementTimeoutMs, LONGEST_TIMER_MS),
    ...settings,
    stream: () => {
      const socket = settings.stream?.() ?? new Socket();
      sockets.add(socket);
      return socket.once("close", () => sockets.delete(socket));
    },
  };
  const pool = new Pool({
    ...config,
    types: CELLS,
    onConnect: async (client) => {
      await Promise.resolve(settings.onConnect?.(client));
      await Pin(client);
    },
  });
  const clients = new Clients(pool);
  const end = async () => {
    await clients.end();
    await Closed(sockets, (error) =>
      Logger.Warn("a PostgreSQL pool did not close in time", error),
    );
  };
  pool.on("error", (err) => {
    Logger.Warn("a pooled PostgreSQL connection failed while it was idle", err);
  });
  try {
    const client = await pool.connect();
    client.release();
  } catch (err) {
    await end();
    throw err;
  }
  return {
    dialect: postgres,
    poolAdvice:
      "Raise pool.max, or set pool.connectionTimeoutMillis to fail rather than wait",
    acquire: async () => new PostgresConnection(await clients.take()),
    idle: IdleClients(clients),
    listen: (channel, heard) => ListenOn(config, channel, heard),
    end,
  };
}
