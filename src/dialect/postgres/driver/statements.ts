import type { ClientBase, QueryResultRow } from "pg";

import { PositionedRow, type Row } from "../../../driver";
import { Bind, type Sql, sql } from "../../../statement";
import { ERRORS } from "../errors";
import { SPELLING } from "../spelling";

export function Run(client: ClientBase, statement: Sql) {
  const bound = Bind(statement, SPELLING);
  return client.query<QueryResultRow>(bound.sql, [...bound.args]);
}

/** A statement's rows, read on any client whose cells `CELLS` parses. */
export async function ReadRows(
  client: ClientBase,
  statement: Sql,
): Promise<Row[]> {
  const { rows } = await Run(client, statement);
  const positions = new Map(
    Object.keys(rows[0] ?? {}).map((column, position) => [column, position]),
  );
  return rows.map((row) => new PositionedRow(positions, Object.values(row)));
}

/**
 * Whether the server would take a statement. `EXPLAIN` checks the account's privileges on what the
 * statement names, which `PREPARE` does not.
 */
export async function PreparesOn(
  client: ClientBase,
  statement: Sql,
): Promise<boolean> {
  try {
    await Run(client, sql`EXPLAIN ${statement}`);
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      ERRORS.classify(error).kind !== "connection" &&
      !ERRORS.unanswered(error)
    ) {
      return false;
    }
    throw error;
  }
}
