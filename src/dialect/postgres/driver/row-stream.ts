import type { HeldConnection, Row, RowStream } from "../../../driver";
import { type Sql, ident, int, sql } from "../../../statement";
import { BEGIN } from "./statements";

const CURSOR = ident("antelopejs_cursor");

/** The connection a cursor holds, which can read a statement once those before it ran. */
interface CursorConnection extends HeldConnection {
  readAfter(before: readonly Sql[], statement: Sql): Promise<Row[]>;
}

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

function Fetch(count: number): Sql {
  return sql`FETCH FORWARD ${int(count)} FROM ${CURSOR}`;
}

/**
 * Opens a statement as a server-side cursor, in a transaction that lasts as long as it is read. The
 * first `batchSize` rows come with the open, so a statement the server refuses, or whose first batch
 * fails, fails the open. Each batch is a statement of its own, so the statement timeout bounds a
 * batch and never the pause between two.
 */
export async function OpenRowStream(
  connection: CursorConnection,
  statement: Sql,
  batchSize: number,
): Promise<RowStream> {
  let ahead: Row[];
  try {
    ahead = await connection.readAfter(
      [BEGIN.session, sql`DECLARE ${CURSOR} NO SCROLL CURSOR FOR ${statement}`],
      Fetch(batchSize),
    );
  } catch (err) {
    await End(connection);
    throw err;
  }
  const isWhole = ahead.length < batchSize;
  let isClosed = false;
  return {
    async next(count) {
      const rows = ahead.slice(0, count);
      ahead = ahead.slice(count);
      return isWhole || rows.length === count
        ? rows
        : rows.concat(await connection.read(Fetch(count - rows.length)));
    },
    async close() {
      if (!isClosed) {
        isClosed = true;
        await End(connection);
      }
    },
  };
}
