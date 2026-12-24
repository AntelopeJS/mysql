import type { EngineFamily } from "../families";
import { DescribeConnectFailure } from "./connect-failure";
import {
  AssertPoolSettings,
  OnDatabase,
  type PostgresPoolSettings,
} from "./options";

/** PostgreSQL, through `pg`. */
export const FAMILY: EngineFamily = {
  name: "PostgreSQL",
  dialects: ["postgres"],
  schemes: ["postgres:", "postgresql:", "socket:"],
  defaults: {
    url: "postgres://postgres@localhost:5432/antelopejs",
    cursorBatchSize: 1000,
    changePollIntervalMs: 5000,
  },
  databases: { kind: "apart", at: OnDatabase },
  assertSettings: (_url, pool: PostgresPoolSettings) =>
    AssertPoolSettings(pool),
  describeConnectFailure: DescribeConnectFailure,
  load: () => import("./driver/index.js"),
  probe: async (request) => (await import("./probe/index.js")).probe(request),
};
