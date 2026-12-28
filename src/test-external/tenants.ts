import { GetOptions } from "../config";
import { Read } from "../connection";
import { sql, stored } from "../statement";
import { OnMysql, PerFamily, Quoted } from "../test/native-sql";

const PREFIX = "ajs_tenant_";
/** The database of the default instance. */
export const MAIN = `${PREFIX}main`;
/** The database that lists the tenants. */
export const CENTRAL = "ajs_central";
/** A tenant whose id a URL, or a text put in place of another, reads as something else. */
export const ODD = "10% $& off";
/** A tenant with no database, whose name a URL takes for the one of `alpha`. */
export const ASTRAY = `astray/../${PREFIX}alpha`;
/** The tenants the central database lists: `drifted` has tables of another shape, and `missing` no database. */
export const LISTED = [
  ODD,
  "alpha",
  ASTRAY,
  "beta",
  "delta",
  "drifted",
  "missing",
];
const FILLED = ["main", ODD, "alpha", "beta", "delta", "drifted"];
/** The rows each table of a tenant is filled with. */
export const ROW_COUNT = 40;

/** The database of a tenant, by its instance's id or by what stands for one. */
export function DatabaseOf(id: string): string {
  return `${PREFIX}${id}`;
}

/** {@link SchemaOf} as a statement names it. */
function Schema(id: string): string {
  return Quoted(SchemaOf(id));
}

/** The schema that holds a tenant's tables, which on MySQL and MariaDB is its database. */
export function SchemaOf(id: string): string {
  return OnMysql() ? DatabaseOf(id) : "shop";
}

/** The URL of the server's owner, on one of its databases. */
export function UrlOf(database?: string): string {
  const url = new URL(process.env.SQL_TEST_OWNER_URL ?? "");
  if (database !== undefined) {
    url.pathname = `/${encodeURI(database)}`;
  }
  return url.toString();
}

/** Runs statements as the server's owner, over a connection of the test's own, so the module stays as it is. */
export async function AsOwner(
  statements: readonly string[],
  database?: string,
): Promise<void> {
  const options = GetOptions();
  const client = await options.family.load();
  const url = UrlOf(database);
  const driver = await client.Open({ ...options, url, pool: {} }, "owner");
  const connection = await driver.acquire();
  try {
    for (const statement of statements) {
      await connection.apply(stored(statement));
    }
  } finally {
    connection.release();
    await driver.end();
  }
}

/** A table that only the database of `url` keeps `code` unique in, and only a tenant's gives `word` a DEFAULT. */
function Codes(schema: string, text: string, isMain: boolean): string[] {
  const numbers = "id int PRIMARY KEY, code int, turned int";
  return isMain
    ? [
        `CREATE TABLE ${schema}.codes (${numbers}, word ${text})`,
        `CREATE UNIQUE INDEX codes_code ON ${schema}.codes (code)`,
      ]
    : [
        `CREATE TABLE ${schema}.codes (${numbers}, word ${text} DEFAULT 'own')`,
        `CREATE INDEX codes_code ON ${schema}.codes (code, turned)`,
      ];
}

/** What one tenant's owner runs, `mark` being what tells its rows from another tenant's. */
function Tables(schema: string, mark: string, index: number): string[] {
  const text = PerFamily({
    mysql: "VARCHAR(100)",
    postgres: "text",
    sqlite: "TEXT",
    sqlserver: "nvarchar(100)",
  });
  const identity = PerFamily({
    mysql: "int AUTO_INCREMENT",
    postgres: "int GENERATED ALWAYS AS IDENTITY",
    sqlite: "INTEGER",
    sqlserver: "int IDENTITY",
  });
  const rows = (row: (id: number) => string) =>
    Array.from({ length: ROW_COUNT }, (_, id) => row(id + 1)).join(", ");
  return [
    ...(OnMysql() ? [] : [`CREATE SCHEMA ${schema}`]),
    `CREATE TABLE ${schema}.accounts (id int PRIMARY KEY, name ${text})`,
    `CREATE TABLE ${schema}.flags (id int PRIMARY KEY, n int)`,
    `CREATE TABLE ${schema}.notes (id ${identity} PRIMARY KEY, label ${text})`,
    `CREATE TABLE ${schema}.raw_log (msg ${text})`,
    ...Codes(schema, text, mark === "main"),
    `INSERT INTO ${schema}.codes (id, code, turned) VALUES ${rows((id) => `(${id}, ${mark === "main" ? id : 7}, ${-id})`)}`,
    `INSERT INTO ${schema}.accounts VALUES ${rows((id) => `(${id}, '${mark} account ${id}')`)}`,
    `INSERT INTO ${schema}.flags VALUES ${rows((id) => `(${id}, ${index * 100 + id})`)}`,
  ];
}

/** Takes a column and a table away, and narrows another column. */
function Drift(schema: string): string[] {
  const narrower = PerFamily({
    mysql: `ALTER TABLE ${schema}.notes MODIFY label VARCHAR(40)`,
    postgres: `ALTER TABLE ${schema}.notes ALTER COLUMN label TYPE varchar(40)`,
    sqlite: "",
    sqlserver: `ALTER TABLE ${schema}.notes ALTER COLUMN label nvarchar(40)`,
  });
  return [
    `ALTER TABLE ${schema}.flags DROP COLUMN n`,
    narrower,
    `DROP TABLE ${schema}.raw_log`,
  ];
}

/** Creates the database of a tenant with its tables, whose numbers start past `index` hundred. */
export async function CreateTenant(id: string, index: number): Promise<void> {
  await AsOwner([`CREATE DATABASE ${Quoted(DatabaseOf(id))}`]);
  await AsOwner(Tables(Schema(id), id, index), DatabaseOf(id));
}

/** Drops every database of the suite, whatever an earlier run left. */
export async function DropTenants(): Promise<void> {
  const force = PerFamily({
    mysql: "",
    postgres: " WITH (FORCE)",
    sqlite: "",
    sqlserver: "",
  });
  const databases = [CENTRAL, ...FILLED.map(DatabaseOf)];
  await AsOwner(
    databases.map((name) => `DROP DATABASE IF EXISTS ${Quoted(name)}${force}`),
  );
}

/** Creates the central database and a database for each tenant that has one. */
export async function CreateTenants(): Promise<void> {
  await DropTenants();
  await AsOwner([`CREATE DATABASE ${CENTRAL}`]);
  await AsOwner(
    [
      "CREATE TABLE tenants (id varchar(50) PRIMARY KEY)",
      `INSERT INTO tenants VALUES ${LISTED.map((id) => `('${id}')`).join(", ")}`,
    ],
    CENTRAL,
  );
  for (const [index, id] of FILLED.entries()) {
    await CreateTenant(id, index);
  }
  await AsOwner(Drift(Schema("drifted")), DatabaseOf("drifted"));
}

/**
 * The databases of named tenants a session is connected to, each as often as it has sessions. On SQL
 * Server these are the module's own connections: the server's telemetry opens every database in turn,
 * and a session stays listed for a while after its connection closed.
 */
export async function TenantSessions(): Promise<string[]> {
  const connected = PerFamily({
    mysql: sql`SELECT DB AS name FROM information_schema.PROCESSLIST`,
    postgres: sql`SELECT datname AS name FROM pg_stat_activity WHERE datname IS NOT NULL`,
    sqlite: sql`SELECT NULL AS name`,
    sqlserver: sql`SELECT DB_NAME(s.database_id) AS name FROM sys.dm_exec_connections AS c JOIN sys.dm_exec_sessions AS s ON s.session_id = c.session_id WHERE s.program_name = '@antelopejs/sql'`,
  });
  return (await Read(connected))
    .map((row) => String(row.get("name")))
    .filter((name) => name.startsWith(PREFIX) && name !== MAIN);
}
