import { AcquireConnection, type HeldConnection } from "../../connection";
import { sql } from "../../statement";

/** A connection in a transaction that has drawn its id, which orders it among the open ones. */
export async function BegunWithXid(): Promise<HeldConnection> {
  const connection = await AcquireConnection();
  await connection.begin("session");
  await connection.apply(sql`SELECT pg_current_xact_id()`);
  return connection;
}
