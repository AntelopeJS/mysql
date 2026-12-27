import type { Probe } from "@antelopejs/interface-database-catalog";

import type { ResolvedOptions } from "../config";
import type { Driver } from "../driver";
import type { DialectId } from "./index";
import { FAMILY as MYSQL } from "./mysql/family";
import type { MysqlPoolSettings } from "./mysql/options";
import { FAMILY as POSTGRES } from "./postgres/family";
import type { PostgresPoolSettings } from "./postgres/options";
import { FAMILY as SQLITE } from "./sqlite/family";
import type { SqlitePoolSettings } from "./sqlite/options";
import { FAMILY as SQLSERVER } from "./sqlserver/family";
import type { SqlServerPoolSettings } from "./sqlserver/options";

/** The pool options of the engine's client library a project may set: connection limits, timeouts, TLS. */
export type PoolSettings =
  | MysqlPoolSettings
  | PostgresPoolSettings
  | SqlitePoolSettings
  | SqlServerPoolSettings;

/**
 * How the databases of one server are read: `together`, over any connection, where a schema id is
 * the name of a database, or `apart`, each over connections of its own, which the options `at`
 * answers open.
 */
type ServerDatabases =
  | { readonly kind: "together" }
  | {
      readonly kind: "apart";
      at(options: ResolvedOptions, database: string): ResolvedOptions;
    };

/** What an engine's options are where a project leaves them out. */
interface EngineDefaults {
  readonly url: string;
  readonly cursorBatchSize: number;
  readonly changePollIntervalMs: number;
  /** How many cursors may be open at once; absent where one past the pool waits for a connection. */
  maxOpenCursors?(url: string, pool: PoolSettings): number;
}

/** The module of a family that imports its client library, loaded only once the family is used. */
export interface DriverModule {
  /**
   * Refuses settings the client library would end the process on, before it opens anything; absent
   * where it has none.
   */
  AssertUsable?(url: string, pool: PoolSettings): void;
  /**
   * Opens a pool, settles the dialect and verifies the server is reachable; ends the pool where it
   * is not. `engineName` is what a message calls an engine the project did not name.
   */
  Open(options: ResolvedOptions, engineName: string): Promise<Driver>;
}

/** The engines one client library speaks to, and what the module knows of them before it loads that library. */
export interface EngineFamily {
  /** What a message calls the engine of the family while no server has said which one it is. */
  readonly name: string;
  readonly dialects: readonly DialectId[];
  /** The URL schemes that name the family, as `URL.protocol` spells them. */
  readonly schemes: readonly string[];
  readonly defaults: EngineDefaults;
  /** How a project reads several databases of one server. Absent where a URL names a file and no server. */
  readonly databases?: ServerDatabases;
  /** Why no statement of the engine can be stopped once it runs, so `statementTimeoutMs` is refused; absent where one can. */
  readonly neverStops?: string;
  /** Refuses connection settings the module sets itself or the client library cannot use. */
  assertSettings(url: string, pool: PoolSettings): void;
  /** Words a failed first connection for the person who configured `url`. */
  describeConnectFailure(err: Error, url: string): string;
  load(): Promise<DriverModule>;
  /** Signs in to a URL of the family outside the AntelopeJS runtime, and loads its client library to do so. */
  readonly probe: Probe;
}

/** Every family. A new client library is one entry here and one directory beside this file. */
const FAMILIES: readonly EngineFamily[] = [POSTGRES, MYSQL, SQLITE, SQLSERVER];

/** The family of an instance that names neither a URL nor a dialect. */
export const DEFAULT_FAMILY = MYSQL;

/** The family a named dialect belongs to. */
export function FamilyOfDialect(id: DialectId): EngineFamily {
  const family = FAMILIES.find((one) => one.dialects.includes(id));
  if (!family) {
    throw new Error(`No engine family speaks '${id}'`);
  }
  return family;
}

/** The scheme a URL starts with, read apart from the rest so a URL that does not parse still names its engine. */
function SchemeOf(url: string): string | undefined {
  return /^[a-z][a-z0-9+.-]*:/i.exec(url)?.[0].toLowerCase();
}

/** The family a connection URL's scheme names, or nothing for a scheme of no engine. */
export function FamilyOfUrl(url: string): EngineFamily | undefined {
  const scheme = SchemeOf(url);
  return FAMILIES.find((one) => one.schemes.some((known) => known === scheme));
}

/** Every URL scheme that names an engine, for a message about a URL that has none of them. */
export const KNOWN_SCHEMES = FAMILIES.flatMap((one) => one.schemes)
  .map((scheme) => `${scheme}//`)
  .join(", ");
