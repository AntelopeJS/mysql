import type { Family } from "./helpers/test-files";
import type { Options } from "../config";
import { GetDialect, Read } from "../connection";
import { type DialectId, IsDialectId } from "../dialect";
import { type Sql, int, join, lit, param, sql } from "../statement";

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
  /** A JSON object of keys and values, each value with a type of its own. */
  readonly object: (members: Sql) => Sql;
  /** Whether a text matches a pattern, whatever its case. */
  readonly matches: (value: Sql, pattern: string) => Sql;
  /** A moment without its zone, or a day at midnight. */
  readonly naive: (value: Sql) => Sql;
  /** Midnight of a day, and of the day after it. */
  readonly midnight: (day: string) => Sql;
  readonly nextMidnight: (day: string) => Sql;
  /** A whole number as text, padded with zeros to `places` digits. */
  readonly padded: (value: Sql, places: number) => Sql;
  /** A character repeated `times` times. */
  readonly repeated: (character: string, times: number) => Sql;
  /** The index of a table's primary key, and one it declares, as {@link IndexesRead} names them. */
  readonly primaryKey: (table: string) => string;
  readonly index: (table: string, index: string) => string;
}

const MYSQL: NativeSql = {
  quote: "`",
  text: (value) => sql`CAST(${value} AS CHAR)`,
  double: (value) => sql`CAST(${value} AS DOUBLE)`,
  object: (members) => sql`JSON_OBJECT(${members})`,
  matches: (value, pattern) => sql`${value} REGEXP ${param(`(?i)${pattern}`)}`,
  naive: (value) => sql`CAST(${value} AS DATETIME(6))`,
  midnight: (day) => sql`CAST(${param(day)} AS DATETIME(6))`,
  nextMidnight: (day) => sql`DATE_ADD(${param(day)}, INTERVAL 1 DAY)`,
  padded: (value, places) =>
    sql`LPAD(CAST(${value} AS CHAR), ${int(places)}, '0')`,
  repeated: (character, times) => sql`REPEAT(${lit(character)}, ${int(times)})`,
  primaryKey: () => "PRIMARY",
  index: (_table, index) => index,
};

const POSTGRES: NativeSql = {
  quote: '"',
  text: (value) => sql`(${value})::text`,
  double: (value) => sql`(${value})::double precision`,
  object: (members) => sql`jsonb_build_object(${members})`,
  matches: (value, pattern) => sql`${value} ~* ${param(pattern)}`,
  naive: (value) => sql`(${value})::timestamp`,
  midnight: (day) => sql`${param(day)}::timestamp`,
  nextMidnight: (day) => sql`${param(day)}::timestamp + interval '1 day'`,
  padded: (value, places) => sql`LPAD((${value})::text, ${int(places)}, '0')`,
  repeated: (character, times) => sql`REPEAT(${lit(character)}, ${int(times)})`,
  primaryKey: (table) => `${table}_pkey`,
  index: (table, index) => `${table}_${index}`,
};

const SQLITE: NativeSql = {
  quote: '"',
  text: (value) => sql`CAST(${value} AS TEXT)`,
  double: (value) => sql`CAST(${value} AS REAL)`,
  object: (members) => sql`json_object(${members})`,
  matches: (value, pattern) =>
    sql`ajs_matches(${value}, ${param(`(?i:${pattern})`)})`,
  naive: (value) => sql`datetime(${value})`,
  midnight: (day) => sql`datetime(${param(day)})`,
  nextMidnight: (day) => sql`datetime(${param(day)}, '+1 day')`,
  padded: (value, places) => sql`printf(${lit(`%0${places}d`)}, ${value})`,
  repeated: (character, times) =>
    sql`printf('%.*c', ${int(times)}, ${lit(character)})`,
  primaryKey: (table) => `${table}_1`,
  index: (table, index) => `${table}__${index}`,
};

const NATIVE: Record<DialectId, NativeSql> = {
  mysql: MYSQL,
  mariadb: MYSQL,
  postgres: POSTGRES,
  sqlite: SQLITE,
};

/** Whether the live server is a PostgreSQL one. */
export function OnPostgres(): boolean {
  return GetDialect().id === "postgres";
}

/** Whether the live database is a SQLite one, which this process runs itself. */
export function OnSqlite(): boolean {
  return GetDialect().id === "sqlite";
}

/** What a test expects of the live server's family of engines, where the engines rightly differ. */
export function PerFamily<T>(expected: Readonly<Record<Family, T>>): T {
  if (OnSqlite()) {
    return expected.sqlite;
  }
  return OnPostgres() ? expected.postgres : expected.mysql;
}

/** The spellings of the live server's engine. */
export function NativeSql(): NativeSql {
  const { id } = GetDialect();
  if (!IsDialectId(id)) {
    throw new Error(`No test spells the SQL of '${id}'`);
  }
  return NATIVE[id];
}

/** The name of the engine under test, as its server reports it. */
export async function ServerEngine(): Promise<string> {
  if (OnSqlite()) {
    return "SQLite";
  }
  const [row] = await Read(sql`SELECT VERSION() AS version`);
  const [engine = "MySQL"] =
    /MariaDB|PostgreSQL/.exec(String(row.get("version"))) ?? [];
  return engine;
}

/** The statement that ends another session of the server, by its id. */
export function EndSession(id: number): Sql {
  return OnPostgres()
    ? sql`SELECT pg_terminate_backend(${int(id)})`
    : sql`KILL ${int(id)}`;
}

/** The `pool` settings that bound the pool to `count` connections. */
export function PoolOf(count: number): Options["pool"] {
  return OnPostgres() ? { max: count } : { connectionLimit: count };
}

/** A whole number as text, padded with zeros to `places` digits. */
export function Padded(value: Sql, places: number): Sql {
  return NativeSql().padded(value, places);
}

/** A JSON object built of its members, by the server. */
export function BuiltObject(members: Record<string, Sql>): Sql {
  const parts = Object.entries(members).map(
    ([key, value]) => sql`${lit(key)}, ${value}`,
  );
  return NativeSql().object(join(parts, sql`, `));
}

/** A name of dotted parts as the engine's messages quote it. */
export function Quoted(...parts: string[]): string {
  const { quote } = NativeSql();
  return parts.map((part) => `${quote}${part}${quote}`).join(".");
}

/** Whether the server is MariaDB 11.8, which lists no member of an object deeper than 31. */
export async function ListsShallowOnly(): Promise<boolean> {
  if (OnSqlite()) {
    return false;
  }
  const [version] = await Read(sql`SELECT VERSION() AS v`);
  return String(version?.get("v")).startsWith("11.8.");
}
