import { GetDialect } from "../connection";
import { type Sql, param, sql } from "../statement";

/**
 * What a test's own statements spell differently on each client library's engines. It is written by
 * hand rather than taken from the dialect, so an expected answer never comes from the code under
 * test.
 */
interface NativeSql {
  /** How the engine quotes a name in a message. */
  readonly quote: string;
  readonly text: (value: Sql) => Sql;
  readonly double: (value: Sql) => Sql;
  /** Whether a text matches a pattern, whatever its case. */
  readonly matches: (value: Sql, pattern: string) => Sql;
  /** A moment without its zone, or a day at midnight. */
  readonly naive: (value: Sql) => Sql;
  /** Midnight of a day, and of the day after it. */
  readonly midnight: (day: string) => Sql;
  readonly nextMidnight: (day: string) => Sql;
  /** The index of a table's primary key, as a plan names it. */
  readonly primaryKey: (table: string) => string;
}

const MYSQL: NativeSql = {
  quote: "`",
  text: (value) => sql`CAST(${value} AS CHAR)`,
  double: (value) => sql`CAST(${value} AS DOUBLE)`,
  matches: (value, pattern) => sql`${value} REGEXP ${param(`(?i)${pattern}`)}`,
  naive: (value) => sql`CAST(${value} AS DATETIME(6))`,
  midnight: (day) => sql`CAST(${param(day)} AS DATETIME(6))`,
  nextMidnight: (day) => sql`DATE_ADD(${param(day)}, INTERVAL 1 DAY)`,
  primaryKey: () => "PRIMARY",
};

const POSTGRES: NativeSql = {
  quote: '"',
  text: (value) => sql`(${value})::text`,
  double: (value) => sql`(${value})::double precision`,
  matches: (value, pattern) => sql`${value} ~* ${param(pattern)}`,
  naive: (value) => sql`(${value})::timestamp`,
  midnight: (day) => sql`${param(day)}::timestamp`,
  nextMidnight: (day) => sql`${param(day)}::timestamp + interval '1 day'`,
  primaryKey: (table) => `${table}_pkey`,
};

/** Whether the live server is a PostgreSQL one. */
export function OnPostgres(): boolean {
  return GetDialect().id === "postgres";
}

/** The spellings of the live server's engine. */
export function NativeSql(): NativeSql {
  return OnPostgres() ? POSTGRES : MYSQL;
}

/** A name of dotted parts as the engine's messages quote it. */
export function Quoted(...parts: string[]): string {
  const { quote } = NativeSql();
  return parts.map((part) => `${quote}${part}${quote}`).join(".");
}
