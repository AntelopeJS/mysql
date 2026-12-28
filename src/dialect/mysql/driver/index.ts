import { type Pool, type PoolConnection, createPool } from "mysql2/promise";

import type { ResolvedOptions } from "../../../config";
import type { Driver } from "../../../driver";
import { Logger } from "../../../logger";
import { Bind, sql } from "../../../statement";
import { DIALECTS, DetectDialect } from "../..";
import type { MysqlDialect } from "..";
import { MODULE_POOL_OPTIONS, type MysqlPoolSettings } from "../options";
import { SPELLING } from "../spelling";
import { GuardConnection, MysqlConnection } from "./connection";
import { ReadRows } from "./statements";

const VERSION_QUERY = sql`SELECT VERSION() AS version`;

/** Connections, by their driver object, that have run the session pin. */
const pinned = new WeakSet<object>();

/** The dialect the project names, where it names one of the family. */
function Configured({
  dialect,
}: Pick<ResolvedOptions, "dialect">): MysqlDialect | undefined {
  return dialect === "mysql" || dialect === "mariadb"
    ? DIALECTS[dialect]
    : undefined;
}

async function DetectedDialect(
  connection: PoolConnection,
): Promise<MysqlDialect> {
  const [row] = await ReadRows(connection, VERSION_QUERY);
  return DIALECTS[DetectDialect(String(row.get("version")))];
}

/** Runs the dialect's session pin on a connection that has not run it yet. */
async function Pin(
  connection: PoolConnection,
  { session }: MysqlDialect,
  statementTimeoutMs: number | undefined,
): Promise<void> {
  if (pinned.has(connection.connection)) {
    return;
  }
  await connection.query(
    Bind(session.pin({ statementTimeoutMs }), SPELLING).sql,
  );
  pinned.add(connection.connection);
}

/**
 * Takes a connection out of the pool and runs `prepare` on it. A connection it fails on is
 * destroyed rather than handed out, so no statement ever runs on an unpinned session.
 */
async function Prepared<T>(
  pool: Pool,
  prepare: (connection: PoolConnection) => Promise<T>,
): Promise<{ readonly connection: PoolConnection; readonly prepared: T }> {
  const connection = await pool.getConnection();
  try {
    return { connection, prepared: await prepare(connection) };
  } catch (err) {
    connection.destroy();
    throw err;
  }
}

/**
 * Ends a pool. `mysql2` fails the end with the failure of a connection it was still opening, which
 * leaves nothing open and says nothing of the server whoever ends the pool goes on to.
 */
async function End(pool: Pool): Promise<void> {
  try {
    await pool.end();
  } catch (err) {
    Logger.Warn("a connection failed as its MySQL pool ended", err);
  }
}

/**
 * Opens a `mysql2` pool, settles the dialect and verifies the server is reachable.
 *
 * Every connection runs the dialect's session pin before its first statement: UTC, the binary
 * NO PAD collation for literals and bound parameters, strict mode and English messages. The pin
 * runs when a connection is first checked out, and a connection whose pin fails is destroyed, so
 * a failure fails the acquisition rather than leaving an unpinned session in the pool. The dialect
 * comes from `SELECT VERSION()` on the first connection unless the options name one.
 */
export async function Open(
  options: ResolvedOptions<MysqlPoolSettings>,
  engineName: string,
): Promise<Driver> {
  const { url, pool: settings, statementTimeoutMs, mode } = options;
  const configured = Configured(options);
  const pool = createPool({
    ...settings,
    uri: url,
    ...MODULE_POOL_OPTIONS,
    flags: [...MODULE_POOL_OPTIONS.flags],
  });
  let named = configured?.name ?? engineName;
  pool.on("connection", (connection) =>
    GuardConnection(connection, () => named),
  );
  let dialect: MysqlDialect;
  try {
    const first = await Prepared(pool, async (connection) => {
      const detected = configured ?? (await DetectedDialect(connection));
      await Pin(connection, detected, statementTimeoutMs);
      return detected;
    });
    first.connection.release();
    dialect = first.prepared;
  } catch (err) {
    await End(pool);
    throw err;
  }
  named = dialect.name;
  return {
    dialect,
    poolAdvice:
      "Raise pool.connectionLimit, or set pool.waitForConnections to false to fail rather than wait",
    async acquire() {
      const { connection } = await Prepared(pool, (taken) =>
        Pin(taken, dialect, statementTimeoutMs),
      );
      return new MysqlConnection(connection, dialect, statementTimeoutMs, mode);
    },
    end: () => End(pool),
  };
}
