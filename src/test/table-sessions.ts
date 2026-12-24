import { type Sql, param, sql } from "../statement";
import type { TableName } from "../dialect/names";
import { type Row, Read } from "../connection";
import { CountOpenCursors } from "../implementations/database/cursors";
import { OnPostgres, OnSqlite, OnSqlServer, Quoted } from "./native-sql";

function Ids(rows: readonly Row[]): number[] {
  return rows.map((row) => Number(row.get("id")));
}

function Relation({ namespace, table }: TableName): Sql {
  return sql`to_regclass(${param(Quoted(namespace ?? "", table))})`;
}

/** The requests SQL Server runs whose text `pattern` matches, and `test` keeps. */
function Requests(pattern: string, test: Sql): Sql {
  return sql`SELECT r.session_id AS id FROM sys.dm_exec_requests AS r CROSS APPLY sys.dm_exec_sql_text(r.sql_handle) AS t WHERE r.session_id <> @@SPID AND t.text LIKE ${param(pattern)} ESCAPE '\\' AND ${test}`;
}

/** A name in a pattern of `LIKE`, where an underscore stands for any character. */
function Escaped(name: string): string {
  return name.replaceAll("_", "\\_");
}

/**
 * The sessions whose cursor holds a statement open over the table, the reader's own left out. SQLite
 * has no session to ask, so its cursors are the ones the module counts.
 */
export async function StreamingSessions(name: TableName): Promise<number[]> {
  if (OnSqlite()) {
    return Array.from({ length: CountOpenCursors() }, (_, id) => id);
  }
  if (OnPostgres()) {
    return Ids(
      await Read(
        sql`SELECT pid AS id FROM pg_locks WHERE relation = ${Relation(name)} AND granted AND mode = 'AccessShareLock' AND pid <> pg_backend_pid()`,
      ),
    );
  }
  if (OnSqlServer()) {
    return Ids(
      await Read(
        Requests(`%SELECT %${Escaped(name.table)}%`, sql`r.command = 'SELECT'`),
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
  if (OnSqlServer()) {
    return Ids(
      await Read(
        Requests(
          `%ALTER TABLE %${Escaped(name.table)}%`,
          sql`r.wait_type LIKE 'LCK%'`,
        ),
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
