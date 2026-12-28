import path from "node:path";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { Client } from "pg";
import { type RowDataPacket, createConnection } from "mysql2/promise";
import { defineConfig } from "@antelopejs/interface-core/config";
import {
  MySqlContainer,
  type StartedMySqlContainer,
} from "@testcontainers/mysql";
import {
  MSSQLServerContainer,
  type StartedMSSQLServerContainer,
} from "@testcontainers/mssqlserver";
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";

import { type ClientDatabase, READER_PASSWORD } from "../test-external/fixture";
import { MysqlClient } from "../test-external/fixture-mysql";
import { POSTGRES_CLIENT } from "../test-external/fixture-postgres";
import { FillSqliteClient } from "../test-external/fixture-sqlite";
import { SQLSERVER_CLIENT } from "../test-external/fixture-sqlserver";
import { DetectDialect } from "../dialect";
import { Client as SqlServerClient } from "../dialect/sqlserver/driver/client";
import { Run as RunRequest } from "../dialect/sqlserver/driver/requests";
import { ConfigurationOf } from "../dialect/sqlserver/options";

const DEFAULT_IMAGE = "mysql:8.4";
const EXTERNAL_MODE = "external";
const DECORATORS_MODE = "decorators";
const REPOSITORY = path.resolve(__dirname, "..", "..");

/**
 * `owned` (unset), `external`, or `decorators`. The decorators suite runs from a wrapper module that
 * holds the decorators' build (`scripts/decorators.sh`), so its tests run in the decorators' own
 * module context and reach this repository as a second module, as a consumer's calls do.
 */
const MODE = process.env.MYSQL_TEST_MODE;

/**
 * The port `api` serves the decorators' routes on, which their `model` tests fetch from:
 * `DECORATORS_TEST_API_PORT`, a free port `scripts/decorators.sh` picks for each run unless the
 * caller sets one, so decorators suites on one machine run side by side.
 */
function ApiPort(): number {
  const raw = process.env.DECORATORS_TEST_API_PORT ?? "";
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < 1 || port > 65_535) {
    throw new Error(
      `DECORATORS_TEST_API_PORT must be a port from 1 to 65535, got "${raw}"; scripts/decorators.sh picks a free one`,
    );
  }
  return port;
}

/** The `api` module entry that serves the decorators' routes on `port`. */
function ApiModuleConfig(port: number) {
  return {
    source: { type: "local" as const, path: ApiModule() },
    config: {
      servers: [{ protocol: "http", host: "127.0.0.1", port }],
      publicBaseUrl: `http://127.0.0.1:${port}`,
    },
  };
}

/** The `@antelopejs/api` module the decorators' routes are served by, installed as a dev dependency. */
function ApiModule(): string {
  return path.dirname(
    require.resolve("@antelopejs/api/package.json", { paths: [REPOSITORY] }),
  );
}

const SUITE_DATABASE_PREFIX = "ajs_";
const SUITE_DATABASE_ENTROPY_BYTES = 6;

let container:
  | StartedMSSQLServerContainer
  | StartedMySqlContainer
  | StartedPostgreSqlContainer
  | undefined;
let adminUrl: string | undefined;
let suiteDatabase: string | undefined;
let suiteFolder: string | undefined;

interface ModuleSettings {
  url: string;
  mode?: string;
  catalog?: CatalogSettings;
}

interface CatalogSettings {
  enabled: boolean;
}

function moduleConfig(config: ModuleSettings) {
  const target = MODE === DECORATORS_MODE ? "mysql" : "local";
  return { modules: { [target]: { config } } };
}

/** The URL options that say how a password reaches a MySQL server that encrypts it with its RSA public key. */
const PUBLIC_KEY_OPTIONS = [
  "ssl",
  "serverPublicKey",
  "allowPublicKeyRetrieval",
];

/** What `MYSQL_TEST_IMAGE` or `MYSQL_TEST_URL` names for an engine that runs in this process. */
const SQLITE_FILE = "sqlite:file";
const SQLITE_MEMORY = "sqlite:memory";
const MEMORY_URL = "sqlite::memory:";

/** What the images of SQL Server start with. */
const SQL_SERVER_IMAGE = "mcr.microsoft.com/mssql/";

/** Whether the container of a run stays up for the next run of its image: `MYSQL_TEST_KEEP=1`. */
const KEEPS_CONTAINER = process.env.MYSQL_TEST_KEEP === "1";

/** Makes a container start as the one a run that kept its own left behind, when there is one. */
function Kept<T extends { withReuse(): object }>(definition: T): T {
  if (KEEPS_CONTAINER) {
    definition.withReuse();
  }
  return definition;
}

/** Whether a URL names a SQLite database, which the suite opens with no server. */
function IsSqlite(url: string): boolean {
  return url.startsWith("sqlite:");
}

/** The URL of a file no other suite opens, in the one folder the cleanup removes. */
function SuiteFile(name: string): string {
  suiteFolder ??= mkdtempSync(path.join(tmpdir(), "ajs-sqlite-"));
  return `sqlite:${path.join(suiteFolder, name)}`;
}

/** The root URL of the server under test: `MYSQL_TEST_URL`, or a container of `MYSQL_TEST_IMAGE`. */
async function ServerUrl(): Promise<string> {
  const { MYSQL_TEST_URL: url, MYSQL_TEST_IMAGE: image = DEFAULT_IMAGE } =
    process.env;
  switch (url ?? image) {
    case SQLITE_FILE:
      return SuiteFile("suite.db");
    case SQLITE_MEMORY:
      return MEMORY_URL;
  }
  if (url) {
    return url;
  }
  if (image.startsWith("postgres")) {
    const postgres = await Kept(new PostgreSqlContainer(image)).start();
    container = postgres;
    return postgres.getConnectionUri();
  }
  if (image.startsWith(SQL_SERVER_IMAGE)) {
    const sqlserver = await Kept(new MSSQLServerContainer(image))
      .acceptLicense()
      .start();
    container = sqlserver;
    return `sqlserver://${sqlserver.getUsername()}:${encodeURIComponent(sqlserver.getPassword())}@${sqlserver.getHost()}:${sqlserver.getPort()}/master?trustServerCertificate=true`;
  }
  const mysql = await Kept(new MySqlContainer(image)).start();
  container = mysql;
  return mysql.getConnectionUri(true);
}

/** Whether a URL names a PostgreSQL server. */
function IsPostgres(url: string): boolean {
  return /^postgres(ql)?:/.test(url);
}

/** Whether a URL names a SQL Server. */
function IsSqlServer(url: string): boolean {
  return url.startsWith("sqlserver:");
}

/**
 * The admin URL of the server under test. Unless it names one of {@link PUBLIC_KEY_OPTIONS}, it
 * fetches the server's public key, which `mysql2` refuses by default over a connection without TLS.
 */
async function AdminUrl(): Promise<string> {
  const server = await ServerUrl();
  if (IsSqlite(server) || IsSqlServer(server)) {
    return server;
  }
  const url = new URL(server);
  if (
    !IsPostgres(url.toString()) &&
    !PUBLIC_KEY_OPTIONS.some((option) => url.searchParams.has(option))
  ) {
    url.searchParams.set("allowPublicKeyRetrieval", "true");
  }
  return url.toString();
}

/** The engine the server under test runs, as the module's dialect detection names it. */
async function EngineOf(url: string) {
  const connection = await createConnection(url);
  try {
    const [rows] = await connection.query<RowDataPacket[]>(
      "SELECT VERSION() AS version",
    );
    return DetectDialect(String(rows[0]?.version));
  } finally {
    await connection.end();
  }
}

/** Whether the server keeps table names as written, so two that differ only by case are two tables. */
async function CaseSensitiveNames(url: string): Promise<boolean> {
  const connection = await createConnection(url);
  try {
    const [rows] = await connection.query<RowDataPacket[]>(
      "SELECT @@lower_case_table_names AS folding",
    );
    return Number(rows[0]?.folding) === 0;
  } finally {
    await connection.end();
  }
}

async function RunOnPostgres(url: string, statements: readonly string[]) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    for (const statement of statements) {
      await client.query(statement);
    }
  } finally {
    await client.end();
  }
}

async function RunOnSqlServer(url: string, statements: readonly string[]) {
  const client = await SqlServerClient.Open(ConfigurationOf(url, {}));
  try {
    for (const statement of statements) {
      await RunRequest(
        client.native,
        { sql: statement, args: [] },
        { isBatch: true, timeoutMs: 0 },
      );
    }
  } finally {
    client.close();
  }
}

async function Run(url: string, statements: readonly string[]) {
  if (IsSqlServer(url)) {
    return RunOnSqlServer(url, statements);
  }
  if (IsPostgres(url)) {
    return RunOnPostgres(url, statements);
  }
  const connection = await createConnection(url);
  try {
    for (const statement of statements) {
      await connection.query(statement);
    }
  } finally {
    await connection.end();
  }
}

function WithDatabase(url: string, database: string, user?: string): string {
  const target = new URL(url);
  target.pathname = `/${database}`;
  if (user) {
    target.username = user;
    target.password = READER_PASSWORD;
  }
  return target.toString();
}

/** A database of the suite's own, so suites sharing one server never share state. */
async function SuiteDatabase(url: string): Promise<string> {
  if (IsSqlite(url)) {
    return url;
  }
  suiteDatabase = `${SUITE_DATABASE_PREFIX}${randomBytes(SUITE_DATABASE_ENTROPY_BYTES).toString("hex")}`;
  await Run(url, [`CREATE DATABASE ${suiteDatabase}`]);
  return WithDatabase(url, suiteDatabase);
}

/** The client's database, as the server a URL names spells it. */
async function ClientOf(url: string): Promise<ClientDatabase> {
  if (IsPostgres(url)) {
    return POSTGRES_CLIENT;
  }
  return IsSqlServer(url)
    ? SQLSERVER_CLIENT
    : MysqlClient(await EngineOf(url), await CaseSensitiveNames(url));
}

/** Drops a suite's database, whatever is still connected to it. */
function DropStatement(url: string, database: string): string {
  if (IsSqlServer(url)) {
    return `ALTER DATABASE ${database} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${database}`;
  }
  const force = IsPostgres(url) ? " WITH (FORCE)" : "";
  return `DROP DATABASE IF EXISTS ${database}${force}`;
}

/**
 * Builds the client database as its owner would, and answers the URL of the account the module is
 * given: the database the external suite reads is one the adapter did not create. The owner's own
 * URL goes to `SQL_TEST_OWNER_URL`, for a test that acts as the client does.
 */
async function ClientUrl(url: string): Promise<string> {
  if (IsSqlite(url)) {
    const client = SuiteFile("sales.db");
    FillSqliteClient(new URL(client).pathname);
    return client;
  }
  const client = await ClientOf(url);
  const ownerUrl = WithDatabase(url, client.database);
  await Run(url, client.create);
  await Run(ownerUrl, client.fill);
  process.env.SQL_TEST_OWNER_URL = ownerUrl;
  return WithDatabase(url, client.database, client.user);
}

export default defineConfig({
  name: "mysql-test",
  cacheFolder: ".antelope/cache",
  modules:
    MODE === DECORATORS_MODE
      ? {
          local: { source: { type: "local", path: "." } },
          mysql: { source: { type: "local", path: REPOSITORY } },
          api: ApiModuleConfig(ApiPort()),
        }
      : { local: { source: { type: "local", path: "." } } },
  test: {
    folder: MODE === DECORATORS_MODE ? "dist/tests" : "dist/test",
    async setup() {
      adminUrl = await AdminUrl();
      if (MODE !== EXTERNAL_MODE) {
        return moduleConfig({ url: await SuiteDatabase(adminUrl) });
      }
      return moduleConfig({
        url: await ClientUrl(adminUrl),
        mode: EXTERNAL_MODE,
        catalog: { enabled: true },
      });
    },
    async cleanup() {
      if (adminUrl && suiteDatabase) {
        await Run(adminUrl, [DropStatement(adminUrl, suiteDatabase)]);
      }
      if (suiteFolder) {
        rmSync(suiteFolder, { recursive: true, force: true });
      }
      if (!KEEPS_CONTAINER) {
        await container?.stop();
      }
    },
  },
});
