import path from "node:path";
import { defineConfig } from "@antelopejs/interface-core/config";

import { ReadRunSettings } from "./settings";

const BENCH_ROOT = path.resolve(__dirname, "..");
const settings = ReadRunSettings();

/** One `ajs` run: this module and the one under test, which implements `@antelopejs/interface-database` for it. */
export default defineConfig({
  name: "sql-bench",
  cacheFolder: ".antelope/cache",
  modules: {
    bench: { source: { type: "local", path: BENCH_ROOT } },
    sql: {
      source: { type: "local", path: settings.module },
      config: { url: settings.url },
    },
  },
  test: { folder: "dist" },
});
