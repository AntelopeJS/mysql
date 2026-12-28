import type { Connection, RowDataPacket } from "mysql2/promise";

import { ClientRow, type Row } from "../../../driver";
import { Bind, type Sql } from "../../../statement";
import type { Dialect } from "../../types";
import { SPELLING } from "../spelling";
import { SendWithoutMissingIndex } from "./missing-index";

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
