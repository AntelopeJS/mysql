import type { EngineFamily } from "../families";
import { DescribeConnectFailure } from "./driver/connect-failure";
import { AssertPoolSettings, type MysqlPoolSettings } from "./options";

/** The connections `mysql2` opens for a pool that sets no `connectionLimit`. */
const DRIVER_CONNECTION_LIMIT = 10;

/** Half of the pool, so cursors cannot take every connection, and never less than one. */
function HalfOfPool(pool: MysqlPoolSettings): number {
  const connections = pool.connectionLimit ?? DRIVER_CONNECTION_LIMIT;
  return Math.max(1, Math.floor(connections / 2));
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
