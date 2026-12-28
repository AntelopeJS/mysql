import { GetRuntimeInfo } from "@antelopejs/interface-core/runtime";

import { ANY_ENGINE, type DialectId, IsDialectId } from "./dialect";
import {
  DEFAULT_FAMILY,
  type EngineFamily,
  FamilyOfDialect,
  FamilyOfUrl,
  KNOWN_SCHEMES,
  type PoolSettings,
} from "./dialect/families";
import { LONGEST_TIMER_MS } from "./dialect/timers";
import { IsString } from "./implementations/database/guards";

/**
 * How aggressively schema registration is allowed to alter existing tables.
 *
 * - `safe`: create missing tables, columns and indexes; refuse changes that could lose data.
 * - `destructive`: additionally allow column type changes and column drops.
 */
export type MigrationMode = "safe" | "destructive";

/**
 * Whose tables an instance serves.
 *
 * - `owned`: the adapter creates and converges the tables it is given, and keeps its own
 *   bookkeeping beside them.
 * - `external`: the tables already exist in a database the adapter does not own. Schema ids name
 *   the server's databases and table and field names are read verbatim; registration reads the
 *   catalog and never runs DDL; rows are read and written, never the structure. `url` is required.
 */
export type Mode = "owned" | "external";

/** Which engine's SQL the instance speaks: detected from the server's version, or named. */
export type DialectSetting = "auto" | DialectId;

/** Whether an external instance answers `@antelopejs/interface-database-catalog`. */
export interface CatalogOptions {
  /**
   * Force the catalog on or off. Unset, it follows the project's development mode: on under
   * `ajs project dev` and `ajs project run`, off under `ajs project start`. The catalog describes
   * and profiles the client's database for a generator, which is development work.
   */
  enabled?: boolean;
}

export type { PoolSettings } from "./dialect/families";

/**
 * Module configuration, as accepted by `construct`.
 */
export interface Options {
  /** Whose tables this instance serves. Defaults to `owned`. */
  mode?: Mode;
  /**
   * Connection string, such as `postgres://user:password@host:port/database` or
   * `sqlite:./data/app.db`. Its scheme names the engine unless `dialect` does.
   */
  url?: string;
  /**
   * Additional pool options of the engine's client library, `pg`, `mysql2` or `tedious`, or those
   * of SQLite's connections. The URL wins over a connection setting given in both, except on MySQL and MariaDB.
   */
  pool?: PoolSettings;
  /** Which engine's SQL to speak. Defaults to `auto`: the URL's scheme, and the version the server reports. */
  dialect?: DialectSetting;
  /** Prefix applied to every generated table name. */
  schemaPrefix?: string;
  /** Schema convergence policy. Defaults to `safe`. */
  migrations?: MigrationMode;
  /** The most rows one read of a cursor hands over. Defaults to 100 on MySQL and MariaDB, and to 1000 on the other engines. */
  cursorBatchSize?: number;
  /**
   * How long a cursor is kept open without a read before being reclaimed. Defaults to 60000. A read
   * hands over up to `cursorBatchSize` rows, so the time a loop spends on the rows of one read counts:
   * a loop slower than this per batch needs a larger value or a smaller `cursorBatchSize`.
   */
  cursorIdleTimeoutMs?: number;
  /**
   * How many cursors may be open at once. An open cursor keeps one pooled connection for as long as
   * it is iterated, so a cursor past this number is refused instead of starving every other
   * statement. Defaults to half of the pool's connections on MySQL and MariaDB, and to at least 1.
   * Unset on the other engines, where a cursor past the pool waits for a connection.
   */
  maxOpenCursors?: number;
  /**
   * How long a statement may run on a pooled connection: `statement_timeout` on PostgreSQL and the
   * client's own clock on SQL Server, which bound a write too, `max_execution_time` on MySQL and
   * `max_statement_time` on MariaDB, which bound reads only. Refused on SQLite, which stops no
   * statement. Unset or 0 leaves statements unbounded. At most 31536000000, one year, the longest
   * MariaDB takes.
   */
  statementTimeoutMs?: number;
  /**
   * How long a change event stays in the log before it is reaped. Defaults to 300000.
   *
   * This is a contract rather than a tuning parameter: it is the answer to *how long may a
   * consumer stall before its feed is ended*. A feed whose watermark falls below what the reaper
   * has already deleted is ended with an error naming the gap.
   */
  changeRetentionMs?: number;
  /** Change events read from the log per round trip. Defaults to 256. */
  changeBatchSize?: number;
  /**
   * How often a write from another process is looked for while a feed is open. Defaults to 5000 on
   * PostgreSQL, where the server announces each write, and to 100 on the other engines. A
   * write from this process wakes its feeds directly.
   */
  changePollIntervalMs?: number;
  /** The catalog an external instance answers. See {@link CatalogOptions}. */
  catalog?: CatalogOptions;
  /** External mode only: a database of the server for each schema instance. See {@link InstanceDatabasesOptions}. */
  instanceDatabases?: InstanceDatabasesOptions;
}

/** Where the ids of the instances an external project serves come from. */
export interface InstanceListOptions {
  /** The database the query runs in, on the server of `url`. Defaults to the database of `url`. */
  database?: string;
  /** A statement whose first column answers one instance id a row. */
  query: string;
}

/**
 * External mode only: a schema instance is a database on the server of `url`.
 *
 * The default instance reads the database of `url`. Registration reads the catalog there, and every
 * instance database is expected to hold the same tables.
 */
export interface InstanceDatabasesOptions {
  /** The name of an instance's database, with `{instance}` where its id goes. */
  database: string;
  list: InstanceListOptions;
  /**
   * How many instance databases may have a pool open at once. Defaults to 10. One more waits until
   * another is idle, and closes it. Without effect on MySQL and MariaDB, whose connections read
   * every database of the server.
   */
  maxOpenPools?: number;
  /** How long an instance database keeps its pool with no statement on it. Defaults to 60000. */
  poolIdleMs?: number;
}

export interface ResolvedInstanceDatabases {
  readonly database: string;
  readonly list: Readonly<InstanceListOptions>;
  readonly maxOpenPools: number;
  readonly poolIdleMs: number;
  /** The database of `url`, known where a schema id is the name of a database. */
  readonly defaultDatabase?: string;
}

export interface ResolvedOptions<Pool = PoolSettings> {
  /** The engines the URL's scheme, or the named dialect, chose. */
  family: EngineFamily;
  mode: Mode;
  url: string;
  pool: Pool;
  dialect: DialectSetting;
  schemaPrefix: string;
  migrations: MigrationMode;
  cursorBatchSize: number;
  cursorIdleTimeoutMs: number;
  maxOpenCursors?: number;
  statementTimeoutMs?: number;
  changeRetentionMs: number;
  changeBatchSize: number;
  changePollIntervalMs: number;
  catalog: CatalogOptions;
  instanceDatabases?: ResolvedInstanceDatabases;
}

const DEFAULT_MODE: Mode = "owned";
const MODES: readonly Mode[] = ["owned", "external"];

const MIGRATION_MODES: readonly MigrationMode[] = ["safe", "destructive"];
const AUTO_DIALECT = "auto";

/**
 * The options that configure what only an owned instance does: its own table names, its DDL, and
 * its change log. An external instance refuses them by name rather than ignoring them, since an
 * option accepted and never applied reads as one that took effect.
 */
const OWNED_ONLY_OPTIONS: readonly (keyof Options)[] = [
  "schemaPrefix",
  "migrations",
  "changeRetentionMs",
  "changeBatchSize",
  "changePollIntervalMs",
];
const DEFAULT_MIGRATIONS: MigrationMode = "safe";
const DEFAULT_SCHEMA_PREFIX = "";
const DEFAULT_CURSOR_IDLE_TIMEOUT_MS = 60_000;
const DEFAULT_CHANGE_RETENTION_MS = 300_000;
const DEFAULT_CHANGE_BATCH_SIZE = 256;

/** What stands for an instance's id in the name of its database. */
export const INSTANCE_PLACEHOLDER = "{instance}";
const DEFAULT_MAX_OPEN_POOLS = 10;
const DEFAULT_POOL_IDLE_MS = 60_000;

const SMALLEST_POSITIVE_INTEGER = 1;
const SMALLEST_TIMEOUT = 0;
/** MariaDB's ceiling on `max_statement_time`, 31,536,000 seconds, in milliseconds. */
const LONGEST_STATEMENT_TIMEOUT_MS = 31_536_000_000;

const NOT_CONFIGURED = `${ANY_ENGINE} adapter is not configured: construct() has not run yet`;

let resolved: ResolvedOptions | undefined;

/**
 * A supplied option read as a safe integer no smaller than `minimum`, refused otherwise.
 *
 * Several of these reach statement text as literals, and the configuration is untyped where it
 * arrives, so an unvalidated value would be arbitrary SQL coming through the configuration surface.
 */
function SafeInteger<Fallback extends number | undefined>(
  option: string,
  supplied: number | undefined,
  fallback: Fallback,
  minimum = SMALLEST_POSITIVE_INTEGER,
  maximum = Number.MAX_SAFE_INTEGER,
): number | Fallback {
  if (supplied === undefined) {
    return fallback;
  }
  if (!Number.isSafeInteger(supplied) || supplied < minimum) {
    const kind = minimum === SMALLEST_TIMEOUT ? "non-negative" : "positive";
    throw new Error(
      `${option} must be a ${kind} safe integer, received ${String(supplied)}`,
    );
  }
  if (supplied > maximum) {
    throw new Error(
      `${option} must be at most ${String(maximum)}, received ${String(supplied)}`,
    );
  }
  return supplied;
}

function ResolveMode(options?: Options): Mode {
  const mode = options?.mode ?? DEFAULT_MODE;
  if (!MODES.includes(mode)) {
    throw new Error(
      `mode must be one of ${MODES.join(", ")}, received ${String(mode)}`,
    );
  }
  if (mode === "external") {
    const refused = OWNED_ONLY_OPTIONS.filter(
      (option) => options?.[option] !== undefined,
    );
    if (refused.length > 0) {
      throw new Error(
        `${refused.join(", ")} cannot be set with mode "external": an external instance owns no tables, runs no DDL and keeps no change log`,
      );
    }
  }
  return mode;
}

function ResolveMigrations(options?: Options): MigrationMode {
  const migrations = options?.migrations ?? DEFAULT_MIGRATIONS;
  if (!MIGRATION_MODES.includes(migrations)) {
    throw new Error(
      `migrations must be one of ${MIGRATION_MODES.join(", ")}, received ${String(migrations)}`,
    );
  }
  return migrations;
}

/** The configured URL, or nothing where the engine's default stands in for it. */
function ConfiguredUrl(mode: Mode, options?: Options): string | undefined {
  if (options?.url !== undefined && options.url.trim() !== "") {
    return options.url;
  }
  if (mode === "external") {
    throw new Error(
      `mode "external" needs a non-empty config.url; set it through the project's envOverrides`,
    );
  }
  return undefined;
}

/** The engines a project speaks to: those of the dialect it names, else those its URL's scheme names. */
function ResolveFamily(
  dialect: DialectSetting,
  url: string | undefined,
): EngineFamily {
  if (dialect !== AUTO_DIALECT) {
    return FamilyOfDialect(dialect);
  }
  if (url === undefined) {
    return DEFAULT_FAMILY;
  }
  const family = FamilyOfUrl(url);
  if (!family) {
    throw new Error(
      `config.url must start with one of ${KNOWN_SCHEMES} so the engine can be read from it; set config.dialect to name the engine of any other URL`,
    );
  }
  return family;
}

function ResolveDialect(supplied?: DialectSetting): DialectSetting {
  if (supplied === undefined || supplied === AUTO_DIALECT) {
    return AUTO_DIALECT;
  }
  if (!IsDialectId(supplied)) {
    throw new Error(
      `dialect must be "${AUTO_DIALECT}" or a supported engine, received ${String(supplied)}`,
    );
  }
  return supplied;
}

/** The bound on a statement, refused on an engine that has none rather than accepted and never applied. */
function ResolveStatementTimeout(
  family: EngineFamily,
  supplied: number | undefined,
): number | undefined {
  if (supplied === undefined) {
    return undefined;
  }
  const timeout = SafeInteger(
    "statementTimeoutMs",
    supplied,
    SMALLEST_TIMEOUT,
    SMALLEST_TIMEOUT,
    LONGEST_STATEMENT_TIMEOUT_MS,
  );
  if (timeout > SMALLEST_TIMEOUT && family.neverStops) {
    throw new Error(
      `statementTimeoutMs cannot be set on ${family.name}: ${family.neverStops}`,
    );
  }
  return timeout;
}

/** The configuration is untyped where it arrives, so text is checked to be text. */
function IsFilledText(value: string | undefined): value is string {
  return IsString(value) && value.trim() !== "";
}

/** The database a URL names, needed where a schema id is the name of one. */
function DefaultDatabase(url: string): string {
  const database = decodeURIComponent(new URL(url).pathname.slice(1));
  if (database === "") {
    throw new Error(
      "instanceDatabases needs config.url to name a database, which is the one of the default instance",
    );
  }
  return database;
}

function ResolveInstanceDatabases(
  mode: Mode,
  { name, databases }: EngineFamily,
  url: string,
  supplied: InstanceDatabasesOptions | undefined,
): ResolvedInstanceDatabases | undefined {
  if (supplied === undefined) {
    return undefined;
  }
  if (mode !== "external") {
    throw new Error(
      `instanceDatabases cannot be set with mode "owned": an owned instance keeps every schema instance in the database of its url`,
    );
  }
  if (!databases) {
    throw new Error(
      `instanceDatabases cannot be set on ${name}: its url names one database file, and no server that holds others`,
    );
  }
  const { database, list } = supplied;
  if (!IsFilledText(database) || !database.includes(INSTANCE_PLACEHOLDER)) {
    throw new Error(
      `instanceDatabases.database must be a database name holding ${INSTANCE_PLACEHOLDER}, received ${JSON.stringify(database)}`,
    );
  }
  if (!IsFilledText(list?.query)) {
    throw new Error(
      "instanceDatabases.list.query must be a statement answering one instance id a row: without it an id could name any database of the server",
    );
  }
  if (list.database !== undefined && !IsFilledText(list.database)) {
    throw new Error(
      "instanceDatabases.list.database must be a database name; leave it out to run the list query in the database of config.url",
    );
  }
  return {
    database,
    list: { database: list.database, query: list.query },
    maxOpenPools: SafeInteger(
      "instanceDatabases.maxOpenPools",
      supplied.maxOpenPools,
      DEFAULT_MAX_OPEN_POOLS,
    ),
    poolIdleMs: SafeInteger(
      "instanceDatabases.poolIdleMs",
      supplied.poolIdleMs,
      DEFAULT_POOL_IDLE_MS,
      SMALLEST_POSITIVE_INTEGER,
      LONGEST_TIMER_MS,
    ),
    defaultDatabase:
      databases.kind === "together" ? DefaultDatabase(url) : undefined,
  };
}

export function SetOptions(options?: Options): ResolvedOptions {
  const mode = ResolveMode(options);
  const configuredUrl = ConfiguredUrl(mode, options);
  const dialect = ResolveDialect(options?.dialect);
  const family = ResolveFamily(dialect, configuredUrl);
  const { defaults } = family;
  const url = configuredUrl ?? defaults.url;
  const pool = options?.pool ?? {};
  family.assertSettings(url, pool);
  resolved = {
    family,
    mode,
    url,
    pool,
    dialect,
    schemaPrefix: options?.schemaPrefix ?? DEFAULT_SCHEMA_PREFIX,
    migrations: ResolveMigrations(options),
    cursorBatchSize: SafeInteger(
      "cursorBatchSize",
      options?.cursorBatchSize,
      defaults.cursorBatchSize,
    ),
    cursorIdleTimeoutMs: Math.min(
      SafeInteger(
        "cursorIdleTimeoutMs",
        options?.cursorIdleTimeoutMs,
        DEFAULT_CURSOR_IDLE_TIMEOUT_MS,
      ),
      LONGEST_TIMER_MS,
    ),
    maxOpenCursors: SafeInteger(
      "maxOpenCursors",
      options?.maxOpenCursors,
      defaults.maxOpenCursors?.(url, pool),
    ),
    statementTimeoutMs: ResolveStatementTimeout(
      family,
      options?.statementTimeoutMs,
    ),
    changeRetentionMs: SafeInteger(
      "changeRetentionMs",
      options?.changeRetentionMs,
      DEFAULT_CHANGE_RETENTION_MS,
    ),
    changeBatchSize: SafeInteger(
      "changeBatchSize",
      options?.changeBatchSize,
      DEFAULT_CHANGE_BATCH_SIZE,
    ),
    changePollIntervalMs: Math.min(
      SafeInteger(
        "changePollIntervalMs",
        options?.changePollIntervalMs,
        defaults.changePollIntervalMs,
      ),
      LONGEST_TIMER_MS,
    ),
    catalog: options?.catalog ?? {},
    instanceDatabases: ResolveInstanceDatabases(
      mode,
      family,
      url,
      options?.instanceDatabases,
    ),
  };
  return resolved;
}

export function GetOptions(): ResolvedOptions {
  if (!resolved) {
    throw new Error(NOT_CONFIGURED);
  }
  return resolved;
}

/** Whether the configured instance serves tables it does not own. */
export function IsExternal(): boolean {
  return GetOptions().mode === "external";
}

/** Whether schema instances are databases here. False before `construct()`, when no instance is one. */
export function HasInstanceDatabases(): boolean {
  return resolved?.instanceDatabases !== undefined;
}

/** Whether the catalog answers: `catalog.enabled` when set, and otherwise the project's development mode. */
export async function IsCatalogEnabled(): Promise<boolean> {
  const configured = GetOptions().catalog.enabled;
  return configured ?? (await GetRuntimeInfo()).dev;
}

export function ClearOptions() {
  resolved = undefined;
}
