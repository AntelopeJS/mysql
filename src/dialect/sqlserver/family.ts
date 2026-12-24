import type { EngineFamily } from "../families";
import { DescribeConnectFailure } from "./connect-failure";
import { AssertPoolSettings, type SqlServerPoolSettings } from "./options";

/** SQL Server, through `tedious`. */
export const FAMILY: EngineFamily = {
  name: "SQL Server",
  dialects: ["sqlserver"],
  schemes: ["sqlserver:", "mssql:"],
  defaults: {
    url: "sqlserver://sa@localhost:1433/antelopejs",
    cursorBatchSize: 1000,
    changePollIntervalMs: 100,
  },
  databases: {
    kind: "apart",
    at: (options, database) => {
      const url = new URL(options.url);
      url.pathname = `/${encodeURIComponent(database)}`;
      return { ...options, url: url.toString() };
    },
  },
  assertSettings: (url, pool: SqlServerPoolSettings) =>
    AssertPoolSettings(url, pool),
  describeConnectFailure: DescribeConnectFailure,
  load: () => import("./driver/index.js"),
  probe: async (request) => (await import("./probe/index.js")).probe(request),
};
