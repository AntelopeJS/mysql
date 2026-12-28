import {
  type ClientBase,
  type Connection,
  Query,
  type QueryResultRow,
} from "pg";

import { ClientRow, type Isolation, type Row } from "../../../driver";
import { Bind, type Bound, type Sql, sql } from "../../../statement";
import { ERRORS } from "../errors";
import { SPELLING } from "../spelling";

export const BEGIN: Record<Isolation, Sql> = {
  "read-committed": sql`BEGIN ISOLATION LEVEL READ COMMITTED`,
  session: sql`BEGIN`,
};

export function Run(client: ClientBase, statement: Sql) {
  const bound = Bind(statement, SPELLING);
  return client.query<QueryResultRow>(bound.sql, bound.args);
}

/** A statement's rows, read on any client whose cells `CELLS` parses. */
export async function ReadRows(
  client: ClientBase,
  statement: Sql,
): Promise<Row[]> {
  const { rows } = await Run(client, statement);
  return rows.map((row) => new ClientRow(row));
}

/** Statements sent as one message, which the server runs in order until one fails. */
class Series extends Query<QueryResultRow> {
  public constructor(
    private readonly statements: readonly Bound[],
    done: (error: Error | undefined) => void,
  ) {
    super("", done);
  }

  public override submit = (connection: Connection): void => {
    connection.stream.cork();
    try {
      for (const { sql: text, args } of this.statements) {
        const values = args.map((value) =>
          Buffer.isBuffer(value) ? value : (value?.toString() ?? null),
        );
        connection.parse({ name: "", text, types: [] }, true);
        connection.bind({ values }, true);
        connection.describe({ type: "P" }, true);
        connection.execute({}, true);
      }
      connection.sync();
    } finally {
      connection.stream.uncork();
    }
  };
}

/** The rows of several statements sent in one round trip, on a client of `pg` written in JavaScript. */
export async function ReadSeries(
  client: ClientBase,
  statements: readonly Sql[],
): Promise<Row[]> {
  const bound = statements.map((statement) => Bind(statement, SPELLING));
  const rows: Row[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      const series = new Series(bound, (error) =>
        error ? reject(error) : resolve(),
      );
      series.on("row", (row) => rows.push(new ClientRow(row)));
      client.query(series);
    });
  } catch (error) {
    if (error instanceof Error) {
      Error.captureStackTrace(error);
    }
    throw error;
  }
  return rows;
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
