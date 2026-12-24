import type { PoolOptions } from "mysql2/promise";

/**
 * The driver options the module sets itself, because the decoding and the statements depend on
 * them: JSON, dates and big numbers arrive as text, `affectedRows` counts matched rows, one
 * statement per call, prepared statements are bounded per connection, and a released connection
 * keeps its session pin.
 */
export const MODULE_POOL_OPTIONS = {
  charset: "UTF8MB4_GENERAL_CI",
  timezone: "Z",
  jsonStrings: true,
  dateStrings: true,
  supportBigNumbers: true,
  bigNumberStrings: true,
  decimalNumbers: false,
  typeCast: true,
  namedPlaceholders: false,
  rowsAsArray: false,
  nestTables: false,
  multipleStatements: false,
  flags: ["FOUND_ROWS"],
  maxPreparedStatements: 128,
  resetOnRelease: false,
} as const satisfies PoolOptions;

/** `pool` options the module owns without listing a value: `url` supplies the URL, the rest stay the driver's. */
const UNSET_MODULE_POOL_OPTIONS = [
  "uri",
  "charsetNumber",
  "queryFormat",
] as const;

/** `pool` options the module owns, which a project's `pool` may not set. */
type ModuleOwnedPoolOption =
  | keyof typeof MODULE_POOL_OPTIONS
  | (typeof UNSET_MODULE_POOL_OPTIONS)[number];

/** `mysql2` pool options a project may set: connection limits, timeouts, TLS. */
export type MysqlPoolSettings = Omit<PoolOptions, ModuleOwnedPoolOption>;

const MODULE_OWNED_POOL_OPTIONS: readonly string[] = [
  ...Object.keys(MODULE_POOL_OPTIONS),
  ...UNSET_MODULE_POOL_OPTIONS,
];

/** Refuses a `pool` option the module sets itself, naming it, rather than letting it change what decoding expects. */
export function AssertPoolSettings(pool: MysqlPoolSettings): void {
  const owned = MODULE_OWNED_POOL_OPTIONS.filter((option) =>
    Object.hasOwn(pool, option),
  );
  if (owned.length > 0) {
    throw new Error(
      `pool.${owned.join(", pool.")} cannot be set: the module sets ${owned.length === 1 ? "it" : "them"} itself`,
    );
  }
}
