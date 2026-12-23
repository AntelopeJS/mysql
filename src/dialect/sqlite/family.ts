import type { EngineFamily } from "../families";
import { DescribeConnectFailure } from "./connect-failure";
import { AssertPoolSettings, type SqlitePoolSettings } from "./options";

/** SQLite, through the client Node.js carries. */
export const FAMILY: EngineFamily = {
  name: "SQLite",
  dialects: ["sqlite"],
  schemes: ["sqlite:", "file:"],
  defaults: {
    url: "sqlite:antelopejs.db",
    cursorBatchSize: 1000,
    changePollIntervalMs: 100,
  },
  neverStops: "it runs in this process, each statement to its end",
  assertSettings: (url, pool: SqlitePoolSettings) =>
    AssertPoolSettings(url, pool),
  describeConnectFailure: DescribeConnectFailure,
  load: () => import("./driver/index.js"),
  probe: async (request) => (await import("./probe/index.js")).probe(request),
};
