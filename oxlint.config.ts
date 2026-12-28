import { defineConfig } from "oxlint";
import {
  ANTELOPE_IGNORE_PATTERNS,
  antelopePreset,
} from "@antelopejs/tooling-configs/oxc/lint";

const ENGINE_MESSAGE =
  "An engine is reached through `src/dialect` (DIALECTS, FAMILIES, or the connection's dialect), never imported directly.";

export default defineConfig({
  extends: [antelopePreset()],
  ignorePatterns: ANTELOPE_IGNORE_PATTERNS,
  options: { typeAware: true },
  rules: {
    "eslint/no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            group: [
              "**/dialect/*/**",
              "**/dialect/mysql",
              "**/dialect/mariadb",
              "**/dialect/postgres",
              "**/dialect/sqlite",
              "**/dialect/sqlserver",
            ],
            message: ENGINE_MESSAGE,
          },
        ],
      },
    ],
  },
  overrides: [
    {
      files: ["src/test/**"],
      rules: {
        "eslint/no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                regex:
                  "/dialect/((mysql|mariadb)(/[^/]+)?|postgres|sqlite|sqlserver)$",
                message: ENGINE_MESSAGE,
              },
            ],
          },
        ],
      },
    },
  ],
});
