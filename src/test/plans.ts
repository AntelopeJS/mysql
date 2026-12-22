import { type Sql, sql } from "../statement";
import { AcquireConnection, Read } from "../connection";
import { OnPostgres } from "./native-sql";

/** An index a JSON plan of PostgreSQL names. */
const INDEX_NAME = /"Index Name": "([^"]+)"/g;

/**
 * PostgreSQL's plan with sequential scans priced out, so the answer says whether an index can serve
 * the statement rather than whether the statistics of the day prefer it.
 */
async function PostgresIndexes(statement: Sql): Promise<string[]> {
  const held = await AcquireConnection();
  try {
    await held.apply(sql`SET enable_seqscan = off`);
    const [row] = await held.read(sql`EXPLAIN (FORMAT JSON) ${statement}`);
    const plan = String(row.get("QUERY PLAN"));
    return [...plan.matchAll(INDEX_NAME)].map(([, name]) => name);
  } finally {
    await held.apply(sql`RESET enable_seqscan`);
    held.release();
  }
}

/** The indexes the live server reads a statement through, as its plan names them. */
export async function IndexesRead(statement: Sql): Promise<string[]> {
  if (OnPostgres()) {
    return PostgresIndexes(statement);
  }
  const plan = await Read(sql`EXPLAIN FORMAT=TRADITIONAL ${statement}`);
  return plan.map((row) => String(row.get("key")));
}
