import type {
  Connection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";

import type { Mode } from "../../../config";
import { ClientRow, type Row } from "../../../driver";
import { Bind, type Bound, type Sql } from "../../../statement";
import type { Dialect } from "../../types";
import { SPELLING } from "../spelling";
import { SendWithoutMissingIndex } from "./missing-index";

/** `ER_NO_SUCH_TABLE`. */
const NO_SUCH_TABLE = 1146;

/** Runs a statement as written on `connection`, through the prepared-statement protocol, and answers its rows. */
export async function ReadRows(
  connection: Connection,
  statement: Sql,
): Promise<Row[]> {
  const [rows] = await SendWithoutMissingIndex(statement, (bound) =>
    connection.execute<RowDataPacket[]>(bound.sql, [...bound.args]),
  );
  return rows.map((row) => new ClientRow(row));
}

/**
 * Runs a write through the prepared-statement protocol, and once more prepared anew where the server
 * misses a table.
 *
 * MariaDB dates a trigger from the start of its `CREATE TRIGGER`. A write prepared while that
 * statement runs, on a table that already has another trigger, passes for newer than the trigger: the
 * server never prepares it again, and every run of it fails with the table the trigger writes as
 * missing. The failed run changed no row of an InnoDB table, and an open transaction keeps its other
 * writes. An external table may be of an engine that keeps the rows a failed statement wrote, so an
 * external write is sent once.
 */
export async function ExecuteWrite(
  connection: Connection,
  bound: Bound,
  mode: Mode,
): Promise<ResultSetHeader> {
  const send = async () => {
    const [result] = await connection.execute<ResultSetHeader>(bound.sql, [
      ...bound.args,
    ]);
    return result;
  };
  try {
    return await send();
  } catch (err) {
    const isMissing =
      err instanceof Error && "errno" in err && err.errno === NO_SUCH_TABLE;
    if (mode === "external" || !isMissing) {
      throw err;
    }
    connection.unprepare(bound.sql);
    return send();
  }
}

/**
 * Whether the server would take a statement from the account on `connection`. It prepares the
 * statement and closes it, never running it, which checks the account's privileges on what the
 * statement names however they reached it. A refusal answers false; a lost connection, or a server
 * that could not take the statement up at all, still fails.
 */
export async function PreparesOn(
  connection: Connection,
  { errors }: Dialect,
  statement: Sql,
): Promise<boolean> {
  const bound = Bind(statement, SPELLING);
  try {
    const prepared = await connection.prepare(bound.sql);
    await prepared.close();
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      errors.classify(error).kind !== "connection" &&
      !errors.unanswered(error)
    ) {
      return false;
    }
    throw error;
  }
}
