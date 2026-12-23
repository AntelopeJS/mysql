import { type Sql, param, sql } from "../statement";
import type { TableName } from "../dialect/names";
import { type Row, Read } from "../connection";
import { OnPostgres, Quoted } from "./native-sql";

function Ids(rows: readonly Row[]): number[] {
  return rows.map((row) => Number(row.get("id")));
}

function Relation({ namespace, table }: TableName): Sql {
  return sql`to_regclass(${param(Quoted(namespace ?? "", table))})`;
}

/** The sessions whose cursor holds a statement open over the table, the reader's own left out. */
export async function StreamingSessions(name: TableName): Promise<number[]> {
  if (OnPostgres()) {
    return Ids(
      await Read(
        sql`SELECT pid AS id FROM pg_locks WHERE relation = ${Relation(name)} AND granted AND mode = 'AccessShareLock' AND pid <> pg_backend_pid()`,
      ),
    );
  }
  const pattern = `SELECT %${name.table}%`;
  return Ids(
    await Read(
      sql`SELECT ID AS id FROM information_schema.PROCESSLIST WHERE INFO LIKE ${param(pattern)} AND INFO NOT LIKE '%PROCESSLIST%'`,
    ),
  );
}

/** The sessions whose `ALTER TABLE` waits for the table's readers to end. */
export async function WaitingAlters(name: TableName): Promise<number[]> {
  if (OnPostgres()) {
    return Ids(
      await Read(
        sql`SELECT pid AS id FROM pg_locks WHERE relation = ${Relation(name)} AND NOT granted`,
      ),
    );
  }
  const pattern = `ALTER TABLE \`${name.table}\`%`;
  return Ids(
    await Read(
      sql`SELECT ID AS id FROM information_schema.PROCESSLIST WHERE INFO LIKE ${param(pattern)} AND STATE = 'Waiting for table metadata lock'`,
    ),
  );
}
