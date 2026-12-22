import type { EngineFamily } from "../families";
import { DescribeConnectFailure } from "./connect-failure";
import { AssertPoolSettings, type PostgresPoolSettings } from "./options";

/** The connections `pg` opens for a pool that sets no `max`. */
const DRIVER_POOL_SIZE = 10;

/** PostgreSQL, through `pg`. */
export const FAMILY: EngineFamily = {
  name: "PostgreSQL",
  dialects: ["postgres"],
  schemes: ["postgres:", "postgresql:", "socket:"],
  defaults: {
    url: "postgres://postgres@localhost:5432/antelopejs",
    cursorBatchSize: 1000,
    changePollIntervalMs: 5000,
    poolSize: (pool: PostgresPoolSettings) => pool.max ?? DRIVER_POOL_SIZE,
  },
  assertSettings: (_url, pool: PostgresPoolSettings) =>
    AssertPoolSettings(pool),
  describeConnectFailure: DescribeConnectFailure,
  load: () => import("./driver/index.js"),
  probe: async (request) => (await import("./probe/index.js")).probe(request),
};
