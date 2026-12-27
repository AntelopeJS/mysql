import type { EngineFamily } from "../families";
import { DescribeConnectFailure } from "./driver/connect-failure";
import { AssertPoolSettings, type MysqlPoolSettings } from "./options";

/** The connections `mysql2` opens for a pool that sets no `connectionLimit`. */
const DRIVER_CONNECTION_LIMIT = 10;

/** The connections `mysql2` opens at most, which it reads in the URL where `pool` does not say. */
function ConnectionLimit(
  url: string,
  { connectionLimit }: MysqlPoolSettings,
): number {
  const inUrl = URL.parse(url)?.searchParams.get("connectionLimit");
  const limit = connectionLimit || Number(inUrl ?? connectionLimit);
  return Number.isNaN(limit) ? DRIVER_CONNECTION_LIMIT : limit;
}

/** Half of the pool, so cursors cannot take every connection, and never less than one. */
function HalfOfPool(url: string, pool: MysqlPoolSettings): number {
  return Math.max(1, Math.floor(ConnectionLimit(url, pool) / 2));
}

/** MySQL and MariaDB, through `mysql2`. */
export const FAMILY: EngineFamily = {
  name: "MySQL or MariaDB",
  dialects: ["mysql", "mariadb"],
  schemes: ["mysql:", "mariadb:"],
  defaults: {
    url: "mysql://root@localhost:3306/antelopejs",
    cursorBatchSize: 100,
    changePollIntervalMs: 100,
    maxOpenCursors: HalfOfPool,
  },
  databases: { kind: "together" },
  assertSettings: (_url, pool: MysqlPoolSettings) => AssertPoolSettings(pool),
  describeConnectFailure: DescribeConnectFailure,
  load: () => import("./driver/index.js"),
  probe: async (request) => (await import("./probe/index.js")).probe(request),
};
