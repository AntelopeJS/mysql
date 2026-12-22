import type { Probe } from "@antelopejs/interface-database-catalog";

import type { ResolvedOptions } from "../config";
import type { Driver } from "../driver";
import type { Dialect, DialectId } from "./index";
import { FAMILY as MYSQL } from "./mysql/family";
import type { MysqlPoolSettings } from "./mysql/options";

/** The pool options of the engine's client library a project may set: connection limits, timeouts, TLS. */
export type PoolSettings = MysqlPoolSettings;

/** What an engine's options are where a project leaves them out. */
interface EngineDefaults {
  readonly url: string;
  readonly cursorBatchSize: number;
  readonly changePollIntervalMs: number;
  /** The connections of a pool whose size the project leaves to the client library. */
  poolSize(pool: PoolSettings): number;
}

/** The module of a family that imports its client library, loaded only once the family is used. */
interface DriverModule {
  /**
   * Opens a pool and verifies the server is reachable; ends the pool where it is not. `configured`
   * is the dialect the project named, and `engineName` what a message calls an engine it did not.
   */
  Open(
    options: ResolvedOptions,
    configured: Dialect | undefined,
    engineName: string,
  ): Promise<Driver>;
}

/** The engines one client library speaks to, and what the module knows of them before it loads that library. */
export interface EngineFamily {
  /** What a message calls the engine of the family while no server has said which one it is. */
  readonly name: string;
  readonly dialects: readonly DialectId[];
  /** The URL schemes that name the family, as `URL.protocol` spells them. */
  readonly schemes: readonly string[];
  readonly defaults: EngineDefaults;
  /** Refuses connection settings the module sets itself or the client library cannot use. */
  assertSettings(url: string, pool: PoolSettings): void;
  /** Words a failed first connection for the person who configured `url`. */
  describeConnectFailure(err: Error, url: string): string;
  load(): Promise<DriverModule>;
  /** Signs in to a URL of the family outside the AntelopeJS runtime, and loads its client library to do so. */
  readonly probe: Probe;
}

/** Every family. A new client library is one entry here and one directory beside this file. */
const FAMILIES: readonly EngineFamily[] = [MYSQL];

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
