import { Bind, type Bound, type Sql } from "../../../statement";
import { SPELLING } from "../spelling";

/** `ER_KEY_DOES_NOT_EXITS`, which refuses a statement that forces an index the table does not have. */
const KEY_DOES_NOT_EXIST = 1176;

/** Whether `err` is the server's refusal of a statement for an index that is missing or invisible. */
export function IsIndexMissing(err: unknown): err is Error {
  return (
    err instanceof Error && "errno" in err && err.errno === KEY_DOES_NOT_EXIST
  );
}

/**
 * Sends a statement, and once more without the indexes it names where the server refused it for one
 * that is missing: not built yet, refused, or dropped by another process. The server refuses it
 * before it reads a row, and an open transaction keeps its snapshot and its writes.
 */
export async function SendWithoutMissingIndex<T>(
  statement: Sql,
  send: (bound: Bound) => Promise<T>,
): Promise<T> {
  try {
    return await send(Bind(statement, SPELLING));
  } catch (err) {
    if (!IsIndexMissing(err)) {
      throw err;
    }
    return send(Bind(statement, SPELLING, true));
  }
}
