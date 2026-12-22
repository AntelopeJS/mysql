import type { PoolConfig } from "pg";

/** `pg` pool options a project may set: connection limits, timeouts, TLS. The module parses every cell itself. */
export type PostgresPoolSettings = Omit<PoolConfig, "types">;

/** Refuses `pool.types`, which would change what decoding expects of a cell. */
export function AssertPoolSettings(pool: PostgresPoolSettings): void {
  if (Object.hasOwn(pool, "types")) {
    throw new Error("pool.types cannot be set: the module sets it itself");
  }
}
