import { type ClientBase, Pool } from "pg";

import type { ResolvedOptions } from "../../../config";
import type { Driver } from "../../../driver";
import { Logger } from "../../../logger";
import { postgres } from "..";
import type { PostgresPoolSettings } from "../options";
import { CELLS } from "./cells";
import { PostgresConnection } from "./connection";
import { ListenOn } from "./listener";

export { AssertUsable } from "./ssl";

/**
 * What every connection runs before its first use. The server reads both settings where a text with
 * no offset, or an ambiguous numeric date, is read as an instant.
 */
const SESSION_PIN = "SET TIME ZONE 'UTC'; SET DateStyle = 'ISO, MDY'";

function Pin(client: ClientBase) {
  return client.query(SESSION_PIN);
}

/**
 * Opens a `pg` pool and verifies the server is reachable.
 *
 * The pin runs in `onConnect`, so a connection it fails on is ended by the pool and never handed
 * out. The pool gets an `error` listener before its first connection: it emits `error` for an idle
 * client whose connection died, and an `error` event with no listener ends the process. The pool
 * drops that client itself, so logging is the whole handling.
 */
export async function Open({
  url,
  pool: settings,
  statementTimeoutMs,
}: ResolvedOptions<PostgresPoolSettings>): Promise<Driver> {
  const pool = new Pool({
    connectionString: url,
    statement_timeout: statementTimeoutMs,
    ...settings,
    types: CELLS,
    onConnect: Pin,
  });
  pool.on("error", (err) => {
    Logger.Warn(
      "the connection under an idle pooled PostgreSQL client failed",
      err,
    );
  });
  try {
    const client = await pool.connect();
    client.release();
  } catch (err) {
    await pool.end();
    throw err;
  }
  return {
    dialect: postgres,
    poolAdvice:
      "Raise pool.max, or set pool.connectionTimeoutMillis to fail rather than wait",
    acquire: async () => new PostgresConnection(await pool.connect()),
    listen: (channel, heard) => ListenOn(url, channel, heard),
    end: () => pool.end(),
  };
}
