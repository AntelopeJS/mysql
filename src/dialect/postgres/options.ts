import type { PoolConfig } from "pg";

import type { ResolvedOptions } from "../../config";
import { NameDatabase } from "../database-url";

/** `pg` pool options a project may set: connection limits, timeouts, TLS. The module parses every cell itself. */
export type PostgresPoolSettings = Omit<PoolConfig, "types">;

/**
 * The options that reach another database of the server. `pg` takes a connection string of the
 * pool's own over the module's, and reads the path of either with `decodeURI`, so the name is
 * written the same way.
 */
export function OnDatabase(
  options: ResolvedOptions<PostgresPoolSettings>,
  database: string,
): ResolvedOptions<PostgresPoolSettings> {
  const { connectionString, ...pool } = options.pool;
  const target = new URL(connectionString ?? options.url);
  if (target.protocol === "socket:") {
    target.searchParams.set("db", database);
  } else {
    NameDatabase(target, database, { encode: encodeURI, decode: decodeURI });
  }
  return { ...options, url: target.toString(), pool };
}

/** Refuses `pool.types`, which would change what decoding expects of a cell. */
export function AssertPoolSettings(pool: PostgresPoolSettings): void {
  if (Object.hasOwn(pool, "types")) {
    throw new Error("pool.types cannot be set: the module sets it itself");
  }
}
