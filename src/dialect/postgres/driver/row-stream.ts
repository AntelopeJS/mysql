import type { HeldConnection, RowStream } from "../../../driver";
import { type Sql, ident, int, sql } from "../../../statement";

const CURSOR = ident("antelopejs_cursor");

/** Ends the cursor's transaction, which closes the cursor, and gives the connection back. */
async function End(connection: HeldConnection): Promise<void> {
  try {
    await connection.rollback();
  } catch {
    connection.destroy();
    return;
  }
  connection.release();
}

/**
 * Opens a statement as a server-side cursor, in a transaction that lasts as long as it is read. A
 * statement the server refuses fails the open. Each batch is a statement of its own, so the
 * statement timeout bounds a batch and never the pause between two.
 */
export async function OpenRowStream(
  connection: HeldConnection,
  statement: Sql,
): Promise<RowStream> {
  try {
    await connection.begin("session");
    await connection.apply(
      sql`DECLARE ${CURSOR} NO SCROLL CURSOR FOR ${statement}`,
    );
  } catch (err) {
    await End(connection);
    throw err;
  }
  let isClosed = false;
  return {
    next: (count) =>
      connection.read(sql`FETCH FORWARD ${int(count)} FROM ${CURSOR}`),
    async close() {
      if (!isClosed) {
        isClosed = true;
        await End(connection);
      }
    },
  };
}
