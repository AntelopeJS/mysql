import type { Family } from "./helpers/test-files";
import type { Options } from "../config";
import { GetDialect, Read } from "../connection";
import { type DialectId, IsDialectId } from "../dialect";
import { type Sql, ident, int, join, lit, param, sql } from "../statement";

/**
 * What a test's own statements spell differently on each client library's engines. It is written by
 * hand rather than taken from the dialect, so an expected answer never comes from the code under
 * test.
 */
interface NativeSql {
  /** What the engine puts before and after a name in a message. */
  readonly quotes: readonly [string, string];
  readonly text: (value: Sql) => Sql;
  readonly double: (value: Sql) => Sql;
  /** A JSON object of its members, each value with a type of its own. */
  readonly object: (members: readonly (readonly [string, Sql])[]) => Sql;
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
  /** Ends a select that sorts, and answers its first `count` rows. */
  readonly first: (count: number) => Sql;
  /** Whether a column of booleans holds true. */
  readonly isTrue: (column: Sql) => Sql;
  /** The index of a table's primary key, and one it declares, as {@link IndexesRead} names them. */
  readonly primaryKey: (table: string) => string;
  readonly index: (table: string, index: string) => string;
}

function KeysAndValues(members: readonly (readonly [string, Sql])[]): Sql {
  return join(
    members.map(([key, value]) => sql`${lit(key)}, ${value}`),
    sql`, `,
  );
}

const Limited = (count: number) => sql`LIMIT ${int(count)}`;
const Itself = (value: Sql) => value;

const MYSQL: NativeSql = {
  quotes: ["`", "`"],
  text: (value) => sql`CAST(${value} AS CHAR)`,
  double: (value) => sql`CAST(${value} AS DOUBLE)`,
  object: (members) => sql`JSON_OBJECT(${KeysAndValues(members)})`,
  matches: (value, pattern) => sql`${value} REGEXP ${param(`(?i)${pattern}`)}`,
  naive: (value) => sql`CAST(${value} AS DATETIME(6))`,
  midnight: (day) => sql`CAST(${param(day)} AS DATETIME(6))`,
  nextMidnight: (day) => sql`DATE_ADD(${param(day)}, INTERVAL 1 DAY)`,
  padded: (value, places) =>
    sql`LPAD(CAST(${value} AS CHAR), ${int(places)}, '0')`,
  repeated: (character, times) => sql`REPEAT(${lit(character)}, ${int(times)})`,
  first: Limited,
  isTrue: Itself,
  primaryKey: () => "PRIMARY",
  index: (_table, index) => index,
};

const POSTGRES: NativeSql = {
  quotes: ['"', '"'],
  text: (value) => sql`(${value})::text`,
  double: (value) => sql`(${value})::double precision`,
  object: (members) => sql`jsonb_build_object(${KeysAndValues(members)})`,
  matches: (value, pattern) => sql`${value} ~* ${param(pattern)}`,
  naive: (value) => sql`(${value})::timestamp`,
  midnight: (day) => sql`${param(day)}::timestamp`,
  nextMidnight: (day) => sql`${param(day)}::timestamp + interval '1 day'`,
  padded: (value, places) => sql`LPAD((${value})::text, ${int(places)}, '0')`,
  repeated: (character, times) => sql`REPEAT(${lit(character)}, ${int(times)})`,
  first: Limited,
  isTrue: Itself,
  primaryKey: (table) => `${table}_pkey`,
  index: (table, index) => `${table}_${index}`,
};

const SQLITE: NativeSql = {
  quotes: ['"', '"'],
  text: (value) => sql`CAST(${value} AS TEXT)`,
  double: (value) => sql`CAST(${value} AS REAL)`,
  object: (members) => sql`json_object(${KeysAndValues(members)})`,
  matches: (value, pattern) =>
    sql`ajs_matches(${value}, ${param(`(?i:${pattern})`)})`,
  naive: (value) => sql`datetime(${value})`,
  midnight: (day) => sql`datetime(${param(day)})`,
  nextMidnight: (day) => sql`datetime(${param(day)}, '+1 day')`,
  padded: (value, places) => sql`printf(${lit(`%0${places}d`)}, ${value})`,
  repeated: (character, times) =>
    sql`printf('%.*c', ${int(times)}, ${lit(character)})`,
  first: Limited,
  isTrue: Itself,
  primaryKey: (table) => `${table}_1`,
  index: (table, index) => `${table}__${index}`,
};

const SQLSERVER: NativeSql = {
  quotes: ["[", "]"],
  text: (value) => sql`CONVERT(nvarchar(4000), ${value})`,
  double: (value) => sql`CAST(${value} AS float)`,
  object: (members) => {
    const columns = members.map(
      ([key, value]) => sql`${value} AS ${ident(key)}`,
    );
    return sql`JSON_QUERY((SELECT ${join(columns, sql`, `)} FOR JSON PATH, INCLUDE_NULL_VALUES, WITHOUT_ARRAY_WRAPPER))`;
  },
  matches: (value, pattern) =>
    sql`${value} COLLATE Latin1_General_CI_AS LIKE ${param(pattern.startsWith("^") ? `${pattern.slice(1)}%` : `%${pattern}%`)}`,
  naive: (value) => sql`CAST(${value} AS datetime2(6))`,
  midnight: (day) => sql`CAST(${param(day)} AS datetime2(6))`,
  nextMidnight: (day) =>
    sql`DATEADD(day, 1, CAST(${param(day)} AS datetime2(6)))`,
  padded: (value, places) =>
    sql`RIGHT(REPLICATE('0', ${int(places)}) + CONVERT(nvarchar(40), ${value}), ${int(places)})`,
  repeated: (character, times) =>
    sql`REPLICATE(CAST(${lit(character)} AS nvarchar(max)), ${int(times)})`,
  first: (count) => sql`OFFSET 0 ROWS FETCH NEXT ${int(count)} ROWS ONLY`,
  isTrue: (column) => sql`${column} = 1`,
  primaryKey: () => "PRIMARY",
  index: (_table, index) => index,
};

const NATIVE: Record<DialectId, NativeSql> = {
  mysql: MYSQL,
  mariadb: MYSQL,
  postgres: POSTGRES,
  sqlite: SQLITE,
  sqlserver: SQLSERVER,
};

/** Whether the live server is a PostgreSQL one. */
export function OnPostgres(): boolean {
  return GetDialect().id === "postgres";
}

/** Whether the live database is a SQLite one, which this process runs itself. */
export function OnSqlite(): boolean {
  return GetDialect().id === "sqlite";
}

/** Whether the live server is a SQL Server one. */
export function OnSqlServer(): boolean {
  return GetDialect().id === "sqlserver";
}

/** Whether the live server is a MySQL or a MariaDB one. */
export function OnMysql(): boolean {
  return FamilyOf(GetDialect().id) === "mysql";
}

function FamilyOf(id: string): Family {
  if (!IsDialectId(id)) {
    throw new Error(`No test knows the family of '${id}'`);
  }
  return id === "mariadb" ? "mysql" : id;
}

/** What a test expects of the live server's family of engines, where the engines rightly differ. */
export function PerFamily<T>(expected: Readonly<Record<Family, T>>): T {
  return expected[FamilyOf(GetDialect().id)];
}

/** The longest `_id` the live server's key holds, or `chars` where it holds a longer one. */
export function IdChars(chars: number): number {
  return Math.min(chars, GetDialect().names.limits?.id ?? chars);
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
  if (OnSqlite() || OnSqlServer()) {
    return GetDialect().name;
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

/** The port a server listens on where a URL names none, by the URL's scheme. */
export const DEFAULT_PORTS: ReadonlyMap<string, number> = new Map([
  ["postgres:", 5432],
  ["postgresql:", 5432],
  ["mysql:", 3306],
  ["mariadb:", 3306],
  ["sqlserver:", 1433],
  ["mssql:", 1433],
]);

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
  return NativeSql().object(Object.entries(members));
}

/** A name of dotted parts as the engine's messages quote it. */
export function Quoted(...parts: string[]): string {
  const [opening, closing] = NativeSql().quotes;
  return parts
    .map((part) => part.replaceAll(closing, closing + closing))
    .map((part) => `${opening}${part}${closing}`)
    .join(".");
}

/** Whether the server is MariaDB 11.8, which lists no member of an object deeper than 31. */
export async function ListsShallowOnly(): Promise<boolean> {
  if (!OnMysql()) {
    return false;
  }
  const [version] = await Read(sql`SELECT VERSION() AS v`);
  return String(version?.get("v")).startsWith("11.8.");
}

/** Inserts `rows` records built by `make` into `table` in batches of at most `batch`. */
export async function InsertInBatches<T>(
  table: { insert(rows: T[]): { run(): Promise<string[]> } },
  rows: number,
  batch: number,
  make: (index: number) => T,
): Promise<void> {
  for (let at = 0; at < rows; at += batch) {
    const slice = Array.from({ length: Math.min(batch, rows - at) }, (_, n) =>
      make(at + n),
    );
    await table.insert(slice).run();
  }
}
