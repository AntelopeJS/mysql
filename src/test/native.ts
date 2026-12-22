import type { PoolConnection } from "mysql2/promise";

import type { HeldConnection } from "../driver";
import { MysqlConnection } from "../dialect/mysql/driver/connection";

/** The `mysql2` connection behind a held one, for a test that drives the client library itself. */
export function Native(held: HeldConnection): PoolConnection {
  if (!(held instanceof MysqlConnection)) {
    throw new Error("the connection is not a mysql2 one");
  }
  return held.native;
}
