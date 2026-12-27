<a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration src="./.github/readme/strip.svg" width="100%" alt="PROVIDER · SQL: part of AntelopeJS, hexagonal architecture beyond your own code. A glowing button reads Star AntelopeJS."></a>

<div align="center">

# `@antelopejs/sql`

<a href="https://www.npmjs.com/package/@antelopejs/sql"><img data-illustration alt="npm" src="https://img.shields.io/npm/v/@antelopejs/sql?style=for-the-badge&labelColor=000000&color=000000"></a> <a href="./LICENSE"><img data-illustration alt="License" src="https://img.shields.io/npm/l/@antelopejs/sql?style=for-the-badge&labelColor=000000&color=000000"></a> <a href="https://discord.gg/g4pFt6eXqu"><img data-illustration alt="Discord" src="https://img.shields.io/badge/Discord-18181B?logo=discord&style=for-the-badge&color=000000"></a> <a href="https://interfaces.antelopejs.com/docs/database"><img data-illustration alt="Documentation" src="https://img.shields.io/badge/Docs-18181B?style=for-the-badge&color=000000"></a> <a href="https://github.com/AntelopeJS/antelopejs"><img data-illustration alt="Star AntelopeJS" src="https://img.shields.io/github/stars/AntelopeJS/antelopejs?label=Star%20AntelopeJS&style=for-the-badge&labelColor=000000&color=000000&logo=github"></a>

**The PostgreSQL, MySQL, MariaDB, SQLite and SQL Server backend of AntelopeJS. It runs the database interface's queries on any of the five with native column types and indexes, and serves existing tables.**

[Documentation](https://interfaces.antelopejs.com/docs/database) · [Interfaces](#interfaces) · [All interfaces and providers](https://github.com/AntelopeJS/antelopejs#ecosystem)

</div>

The SQL backend of AntelopeJS. It runs the queries of the database interface on PostgreSQL with the [`pg`](https://github.com/brianc/node-postgres) driver, on MySQL or MariaDB with the [`mysql2`](https://github.com/sidorares/node-mysql2) driver, on SQL Server with the [`tedious`](https://github.com/tediousjs/tedious) driver, and on SQLite with the client that Node.js carries. It maps schema definitions onto relational tables with native column types and indexes. It can also serve tables that already exist in a database it does not own.

## Interfaces

| Interface                                                                                            | Documentation                                               |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| [`@antelopejs/interface-database`](https://github.com/AntelopeJS/interface-database)                 | [Database](https://interfaces.antelopejs.com/docs/database) |
| [`@antelopejs/interface-database-catalog`](https://github.com/AntelopeJS/interface-database-catalog) | [The catalog](./docs/external-mode.md#the-catalog)          |

The database interface pages document schemas, tables, queries, change feeds and atomic mutations. The catalog answers on an external instance only.

## Requirements

<!-- antelopejs-docs-node:start -->

This package requires Node.js `>=24`.
<!-- antelopejs-docs-node:end -->

The module runs on the servers that `images` names in [`scripts/test.sh`](scripts/test.sh), and `pnpm test` runs every suite on each of them:

| Engine     | Tested images                                                                                     | Client library                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| PostgreSQL | `postgres:18-alpine`                                                                              | [`pg`](https://node-postgres.com)                                                      |
| MySQL      | `mysql:8.4`, `mysql:9.7`                                                                          | [`mysql2`](https://github.com/sidorares/node-mysql2)                                   |
| MariaDB    | `mariadb:11.8`, `mariadb:12.3`                                                                    | `mysql2`                                                                               |
| SQLite     | a file, and memory                                                                                | [`node:sqlite`](https://nodejs.org/docs/latest-v24.x/api/sqlite.html), part of Node.js |
| SQL Server | `2017-latest`, `2019-latest`, `2022-latest` and `2025-latest` of `mcr.microsoft.com/mssql/server` | [`tedious`](https://github.com/tediousjs/tedious)                                      |

The three client libraries are dependencies of the package. The module loads only the one that your engine needs.

SQLite needs no server and no package. A project that starts with `sqlite:./data/app.db` can move to a server later, with the same schemas and the same queries. [SQLite](./docs/engines/sqlite.md) lists what it does differently, and [its limits](./docs/engines/sqlite.md#limits).

### What PostgreSQL needs

The server must provide the function `pg_input_is_valid`, which PostgreSQL has since version 16. With it, a stored text that is not a date reads as `null` where a date is expected, and does not fail the query. The server needs no setting for change feeds and no time zone tables.

### What a SQL Server database needs

A database of compatibility level 130 or higher, which is the default of every tested version. A read waits for open writes unless the database keeps versions of its rows, so have its owner run `ALTER DATABASE CURRENT SET ALLOW_SNAPSHOT_ISOLATION ON`. An owned instance runs it itself where its account may. See [SQL Server](./docs/engines/sqlserver.md#what-the-account-needs).

### What MySQL and MariaDB need

A server with binary logging on needs `binlog_format` set to `ROW` or `MIXED`, the defaults of MySQL and MariaDB. The module runs an owned update, delete or replace, an insert with a conflict mode, an external insert, and the numbering of a change feed's log at READ COMMITTED. InnoDB logs a write at that isolation only as rows, so a server at `binlog_format = STATEMENT` refuses each of them with errno 1665. A write refused this way, and a change feed that cannot number its log, fails with an error that names `binlog_format` and both formats it takes. Set the format with `SET GLOBAL binlog_format = 'ROW'` and in the server's configuration file, then restart the application: a connection keeps the format it opened with. A server with binary logging off needs no setting.

A date part read in a named time zone, such as `hours("Europe/Paris")`, needs the server's time zone tables (`mysql.time_zone_name` and the tables beside it). The official `mysql` and `mariadb` images load them unless `MYSQL_INITDB_SKIP_TZINFO` or `MARIADB_INITDB_SKIP_TZINFO` is set. On a server without them, every named zone, `UTC` included, reads as `null` with no error. Load them with `mysql_tzinfo_to_sql /usr/share/zoneinfo | mysql -u root mysql` or `mariadb-tzinfo-to-sql /usr/share/zoneinfo | mariadb -u root mysql`. An offset such as `"+02:00"` needs no tables. See [Behaviour worth knowing](./docs/behaviour.md#reading-a-value).

## Install

```bash
ajs project modules add @antelopejs/sql
```

The command writes the module's default configuration, the URL `mysql://root@localhost:3306/antelopejs` with `migrations: "safe"`. For any other engine, replace that URL with your own, as [Configuration](#configuration) shows.

To replace `@antelopejs/postgres` or `@antelopejs/mysql`, follow [the migration page](./docs/migration.md). It takes no data migration.

### What the account needs

The database that the URL names must exist, because the module never creates one. SQLite is the exception: it has no account, and the module creates the file. On the other engines, the account in the URL needs these rights on it:

- **PostgreSQL:** `CREATE` on the database. The module creates one PostgreSQL schema per schema id, and one named `__antelope` for its own tables. It must also own those schemas and what they hold, which it does when it created them. So connect every process of a project with the same role.
- **MySQL and MariaDB:** `CREATE`, `ALTER`, `INDEX`, `TRIGGER`, `LOCK TABLES`, `SELECT`, `INSERT`, `UPDATE` and `DELETE`.
- **SQL Server:** the roles `db_ddladmin`, `db_datareader` and `db_datawriter`. The tables go in the default schema of the account's user.

An external instance needs less. [The account to connect with](./docs/external-mode.md#the-account-to-connect-with) lists its grants.

On MySQL and MariaDB, a change feed can need one more right. The first `changes()` on a table creates triggers on it. With binary logging on, which is MySQL's default, the server refuses `CREATE TRIGGER` (errno 1419) unless the account holds `SUPER` or the server runs with `log_bin_trust_function_creators = 1`. Before you open a change feed, either `GRANT SUPER ON *.* TO` the account, or run `SET GLOBAL log_bin_trust_function_creators = 1` and put it in the server's configuration file. `SYSTEM_VARIABLES_ADMIN` and `SET_ANY_DEFINER` do not replace `SUPER` for a trigger, on 8.4 or 9.7. Without either, the feed fails with an error that names both remedies. See [Change feeds](./docs/change-feeds.md#what-the-account-needs).

## Configuration

The scheme of `url` names the engine. This project stores its data in PostgreSQL:

```typescript [antelope.config.ts]
import { defineConfig } from "@antelopejs/interface-core/config";

export default defineConfig({
  name: "my-project",
  modules: {
    sql: {
      source: {
        type: "package",
        package: "@antelopejs/sql",
        version: "latest",
      },
      config: {
        url: "postgres://app@localhost:5432/my_project",
        migrations: "safe",
        pool: { max: 10 },
      },
    },
  },
  envOverrides: {
    DATABASE_URL: "modules.sql.config.url",
  },
});
```

For MySQL or MariaDB, only the `config` block changes:

```typescript fragment
config: {
  url: "mysql://app@localhost:3306/my_project",
  migrations: "safe",
  pool: { connectionLimit: 10 },
},
```

For SQL Server:

```typescript fragment
config: {
  url: "sqlserver://app@localhost:1433/my_project",
  migrations: "safe",
  pool: { connectionLimit: 10 },
},
```

For SQLite, the URL names a file, and the module creates it:

```typescript fragment
config: {
  url: "sqlite:./data/app.db",
  migrations: "safe",
},
```

| Key            | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`         | `"owned"` (default) creates and converges the tables. `"external"` serves existing tables without changing them.                                                                                                                                                                                                                                                                                                                                                                 |
| `url`          | Connection string. `postgres://`, `postgresql://` and `socket://` name PostgreSQL. `mysql://` and `mariadb://` name MySQL or MariaDB, and the server's version says which. `sqlite:` and `file:` name SQLite. `sqlserver://` and `mssql://` name SQL Server.                                                                                                                                                                                                                     |
| `dialect`      | `"postgres"`, `"mysql"`, `"mariadb"`, `"sqlite"` or `"sqlserver"`, for a URL with another scheme. `"auto"` (default) reads the scheme.                                                                                                                                                                                                                                                                                                                                           |
| `migrations`   | `"safe"` (default) adds columns and indexes, and also drops or swaps the indexes that the module owns. `"destructive"` also retypes and drops columns. See [Schema convergence](./docs/storage.md#schema-convergence).                                                                                                                                                                                                                                                           |
| `schemaPrefix` | Prefix for the names of the PostgreSQL schemas, or of the tables on the other engines, for several applications that share one database.                                                                                                                                                                                                                                                                                                                                         |
| `pool`         | Options of the client library: [`pg.Pool`](https://node-postgres.com/apis/pool), the [`mysql2` pool](https://sidorares.github.io/node-mysql2/docs#using-connection-pools), or [those of `tedious`](./docs/engines/sqlserver.md#the-url-and-the-options) that say how SQL Server is reached. The URL wins over a connection setting it also has, except on MySQL and MariaDB, where `pool` wins. SQLite takes [two of its own](./docs/engines/sqlite.md#the-url-and-the-options). |

[docs/configuration.md](./docs/configuration.md) lists every key, with its default on each engine, and the `pool` options that the module refuses.

### MySQL without TLS

MySQL signs an account in with `caching_sha2_password` by default. The first sign-in after the server starts, or after the account's password changes, needs the server's RSA public key to encrypt the password. `mysql2` 3.26 and later refuse to fetch that key over a connection without TLS, because anyone on the network path could swap it and read the password. Give the module one of these, in the query of `url` or in `pool`:

- `ssl`, to connect over TLS, such as `?ssl={"rejectUnauthorized":true}`.
- `serverPublicKey`, the server's public key in PEM, which `SHOW STATUS LIKE 'Caching_sha2_password_rsa_public_key'` prints.
- `allowPublicKeyRetrieval=true`, to fetch the key anyway, on a network you trust, such as a local container.

Without one of them, the sign-in fails with `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`. The module and [the probe](./docs/probe.md) name the three options in their answer. A connection through `socketPath` needs none of them.

## Quick start

In the module that stores data, add the database interface:

```bash
pnpm add @antelopejs/interface-database
```

Then follow the [database interface guide](https://framework.antelopejs.com/docs/guides/database) to declare a schema and query it. The same code runs on the five SQL engines, on [`@antelopejs/mongodb`](https://github.com/AntelopeJS/mongodb) and on [`@antelopejs/rethinkdb`](https://github.com/AntelopeJS/rethinkdb). [Behaviour worth knowing](./docs/behaviour.md) records where their answers differ.

## Storage layout

Unlike the document-store backends, this module turns schema field declarations into DDL. Every table of a schema is a real table, and each declared scalar field is a column with a native type. A query compiles to a single SQL statement. Filters become `WHERE` clauses, joins become `JOIN`s, and a `filter` or `orderBy` over an indexed field reaches its index.

These hold on every engine:

- Objects, arrays and undeclared fields live in JSON columns.
- An `_instance` discriminator column keeps schema instances apart.
- A dotted index field such as `title.fr` reads a nested JSON path.
- Registration adds the missing columns, then builds the secondary indexes in the background. It refuses to retype or drop a column unless you turn that on.
- Change feeds are triggers, one log and a pull-based reader.

The engines differ here:

|                             | PostgreSQL                                             | MySQL and MariaDB                                                               | SQLite                                                                        | SQL Server                                                                               |
| --------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| A table's name              | `<tableId>`, in the schema `<schemaPrefix><schemaId>`  | `<schemaPrefix><schemaId>__<tableId>`, in the database the URL names            | `<schemaPrefix><schemaId>__<tableId>`, in the file                            | `<schemaPrefix><schemaId>__<tableId>`, in the default schema of the account              |
| JSON columns                | `jsonb`                                                | `JSON`                                                                          | Text                                                                          | Text                                                                                     |
| Text comparison             | The database's collation                               | By code point, in `utf8mb4_0900_bin`, or `utf8mb4_nopad_bin` on MariaDB         | By code point                                                                 | By UTF-16 unit                                                                           |
| An index on text            | Keys on the column                                     | Keys on a generated `VIRTUAL` column                                            | Keys on the column                                                            | Keys on a computed column                                                                |
| An index on a JSON path     | Keys on the expression that a read of the path uses    | Keys on a generated `VIRTUAL` column                                            | Keys on the expression that a read of the path uses                           | Keys on a computed column                                                                |
| Tables and columns converge | In one transaction                                     | One statement per step, so a stop part way is finished by the next registration | In one transaction                                                            | In one transaction                                                                       |
| Index builds                | `CREATE INDEX CONCURRENTLY`                            | Online, except a `multi` index, which blocks writes to its table                | In one statement, which every other writer waits for                          | Online on the Enterprise and Developer editions. On the others, writes to the table wait |
| Change feed triggers        | Per statement, with a notification that wakes the feed | Per row. The feed looks for writes of other processes every 100 ms by default   | Per row. The feed looks for writes of other processes every 100 ms by default | Per statement. The feed looks for writes of other processes every 100 ms by default      |

## Documentation

- [Database](https://interfaces.antelopejs.com/docs/database) is the `@antelopejs/interface-database` contract that this module implements.
- [Configuration](https://framework.antelopejs.com/docs/concepts/configuration) covers module sources, `config` blocks and config variables in `antelope.config.ts`.

This repository documents what is specific to the SQL backend. A page that names an engine in its title holds what only that engine does:

|                                                                         |                                                                                                                                                       |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Migration](./docs/migration.md)                                        | Replacing `@antelopejs/postgres` or `@antelopejs/mysql`, and every behaviour that differs afterwards                                                  |
| [Configuration](./docs/configuration.md)                                | Every option `construct` accepts, with its default on each engine, and [one database per instance](./docs/configuration.md#one-database-per-instance) |
| [Storage and schema](./docs/storage.md)                                 | What a registered schema becomes in the database, the field-type table, and how registration converges                                                |
| [Indexes](./docs/indexes.md)                                            | How a declared index becomes an index of the database, and which queries reach it                                                                     |
| [Change feeds](./docs/change-feeds.md)                                  | `changes()`, its ordering guarantee, its retention contract and its blind spots                                                                       |
| [Behaviour worth knowing](./docs/behaviour.md)                          | Things that answer rather than throw, where the answer may surprise you, and a comparison of the engines                                              |
| [Batches](./docs/batches.md)                                            | Several queries that apply all or none, and what happens when two batches wait for each other                                                         |
| [Group callbacks](./docs/group-callbacks.md)                            | Nested queries and aggregates inside the callback of a `group`, and what MariaDB refuses                                                              |
| [Errors and refusals](./docs/errors.md)                                 | Everything the module refuses, with the message it refuses by                                                                                         |
| [External mode](./docs/external-mode.md)                                | Reading and writing tables the module did not create, in a database it does not own                                                                   |
| [The connection probe](./docs/probe.md)                                 | Checking a URL and what its account may do, outside the AntelopeJS runtime                                                                            |
| [PostgreSQL](./docs/engines/postgresql.md)                              | The storage, the indexes and convergence, null fields, sorting, writes that contend, regular expressions and external mode                            |
| [Change feeds on PostgreSQL](./docs/engines/postgresql-change-feeds.md) | The order events arrive in, the unlogged log, and what a crash of the server does to a feed                                                           |
| [MariaDB](./docs/engines/mariadb.md)                                    | Running on MariaDB 11.8 and 12.3, and every place it behaves differently from MySQL                                                                   |
| [Queries on MariaDB](./docs/engines/mariadb-queries.md)                 | Escaped and repeated keys, nested queries that read their outer row, and how fast MariaDB reads nested fields                                         |
| [SQLite](./docs/engines/sqlite.md)                                      | Running with no server: the URL, the files, the storage, writers in several processes, change feeds, external files and limits                        |
| [SQL Server](./docs/engines/sqlserver.md)                               | The URL, the account, the storage, the indexes, regular expressions, change feeds, external mode and limits                                           |

## Compatibility

<!-- antelopejs-docs-compat:start -->

| Package                                  | Supported                                                   | Tested with                                                 |
| ---------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------- |
| `@antelopejs/interface-core`             | `~0.5.1`                                                    | `0.5.6`                                                     |
| `@antelopejs/interface-database`         | `https://pkg.pr.new/@antelopejs/interface-database@66c6b66` | `https://pkg.pr.new/@antelopejs/interface-database@66c6b66` |
| `@antelopejs/interface-database-catalog` | `~0.1.1`                                                    | `0.1.2`                                                     |

<!-- antelopejs-docs-compat:end -->

CI tests every Node.js major listed under `node-versions` in [`.github/workflows/ci.yml`](.github/workflows/ci.yml), and [`.nvmrc`](.nvmrc) names the version for local work. The `dependencies` field of [`package.json`](package.json) sets the ranges of the `pg`, `mysql2` and `tedious` drivers, and [`scripts/test.sh`](scripts/test.sh) names the images that the tests run against.

## Contributing

The `engines` field of [`package.json`](package.json) sets the Node.js floor. The floor comes from Testcontainers, a dev dependency whose own `engines` field and whose bundled `undici` set the same major.

```bash
pnpm install
pnpm lint
pnpm format:check
pnpm knip
pnpm test:unit      # fast loop: this repository's unit specs, no Docker
pnpm test           # everything, on PostgreSQL 18, MySQL 8.4 and 9.7, MariaDB 11.8 and 12.3, SQLite, and SQL Server 2017 to 2025
```

`pnpm test` starts server containers with Docker, so it needs a Docker daemon. It starts the Developer edition of SQL Server with `ACCEPT_EULA=Y`, which accepts Microsoft's license for you. On each image it runs this repository's own tests, the external-mode tests, the shared conformance suites of the interfaces listed in `antelopeJs.implements`, the `@antelopejs/interface-database-decorators` suite through [`scripts/decorators.sh`](scripts/decorators.sh), and the generated query chains of the [`formal-pipeline-chains`](.agents/skills/formal-pipeline-chains/SKILL.md) check.

These variables change a run. The `MYSQL_TEST_` ones apply to every engine:

| Variable              | What it sets                                                                                                                                                    |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MYSQL_TEST_IMAGES`   | A space-separated list of images to test instead of the eleven. `sqlite:file` and `sqlite:memory` start no container                                            |
| `MYSQL_TEST_PARALLEL` | How many images run at a time, `2` by default, because the change-feed tests measure how long a server takes                                                    |
| `MYSQL_TEST_SERVERS`  | How many servers each image gets, `4` by default. The test files go to them slowest first, by the seconds in [`scripts/test-times.tsv`](scripts/test-times.tsv) |
| `MYSQL_TEST_TIMES`    | A file. Every test file then runs alone, and its slowest time is written there, which is how to refresh that table                                              |
| `MYSQL_TEST_URL`      | An existing server to test instead of a container                                                                                                               |
| `ANTELOPEJS_CI_SHARD` | A part of the images, as each CI `Test` leg runs. `2/6` runs every sixth image starting at the second. Only the first shard runs the unit specs on their own    |

`MYSQL_TEST_URL` must point to a disposable server, because the suites create and drop databases and accounts. Its scheme names the engine. `sqlite:file` tests a new file, and `sqlite:memory` a database in memory:

```bash
MYSQL_TEST_URL=postgres://postgres:secret@localhost:5432/postgres pnpm test
MYSQL_TEST_URL=mysql://root:secret@localhost:3306/mysql pnpm test
MYSQL_TEST_URL=sqlite:file pnpm test
MYSQL_TEST_URL='sqlserver://sa:secret@localhost:1433/master?trustServerCertificate=true' pnpm test
```

Read the [contribution guidelines](CONTRIBUTING.md) before opening a pull request.

## Part of AntelopeJS

This package belongs to [AntelopeJS](https://github.com/AntelopeJS/antelopejs), the TypeScript framework where modules depend on contracts and the application chooses the provider. The open-source back office [AntelopeJS DMS](https://github.com/AntelopeJS/dms) is built on it.

<!-- antelopejs-framework-modules:start -->

| Area         | Contracts                                                                                                                                                                                                                                                                                                                                                                                                                  | Providers                                                                                                                                                                                                                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API          | [`interface-api`](https://github.com/AntelopeJS/interface-api) · [`interface-api-util`](https://github.com/AntelopeJS/interface-api-util) · [`interface-data-api`](https://github.com/AntelopeJS/interface-data-api)                                                                                                                                                                                                       | [`api`](https://github.com/AntelopeJS/api)                                                                                                                                                                                                          |
| Auth         | [`interface-auth`](https://github.com/AntelopeJS/interface-auth)                                                                                                                                                                                                                                                                                                                                                           | [`auth-jwt`](https://github.com/AntelopeJS/auth-jwt)                                                                                                                                                                                                |
| Database     | [`interface-database`](https://github.com/AntelopeJS/interface-database) · [`interface-database-decorators`](https://github.com/AntelopeJS/interface-database-decorators) · [`interface-database-catalog`](https://github.com/AntelopeJS/interface-database-catalog) · [`interface-mongodb`](https://github.com/AntelopeJS/interface-mongodb) · [`interface-rethinkdb`](https://github.com/AntelopeJS/interface-rethinkdb) | [`postgres`](https://github.com/AntelopeJS/postgres) · [`mysql`](https://github.com/AntelopeJS/mysql) · [`mongodb`](https://github.com/AntelopeJS/mongodb) · [`rethinkdb`](https://github.com/AntelopeJS/rethinkdb)                                 |
| Event store  | [`interface-event-store`](https://github.com/AntelopeJS/interface-event-store)                                                                                                                                                                                                                                                                                                                                             | [`event-store-database`](https://github.com/AntelopeJS/event-store-database) · [`clickhouse`](https://github.com/AntelopeJS/clickhouse)                                                                                                             |
| Redis        | [`interface-redis`](https://github.com/AntelopeJS/interface-redis) · [`interface-redis-scheduler`](https://github.com/AntelopeJS/interface-redis-scheduler)                                                                                                                                                                                                                                                                | [`redis`](https://github.com/AntelopeJS/redis)                                                                                                                                                                                                      |
| Email        | [`interface-email`](https://github.com/AntelopeJS/interface-email)                                                                                                                                                                                                                                                                                                                                                         | [`nodemailer`](https://github.com/AntelopeJS/nodemailer) · [`brevo`](https://github.com/AntelopeJS/brevo)                                                                                                                                           |
| File storage | [`interface-file-storage`](https://github.com/AntelopeJS/interface-file-storage)                                                                                                                                                                                                                                                                                                                                           | [`file-storage-local`](https://github.com/AntelopeJS/file-storage-local) · [`file-storage-s3`](https://github.com/AntelopeJS/file-storage-s3)                                                                                                       |
| Payments     | [`interface-payment`](https://github.com/AntelopeJS/interface-payment) · [`interface-subscriptions`](https://github.com/AntelopeJS/interface-subscriptions) · [`interface-stripe`](https://github.com/AntelopeJS/interface-stripe)                                                                                                                                                                                         | [`stripe`](https://github.com/AntelopeJS/stripe) · [`mollie`](https://github.com/AntelopeJS/mollie) · [`checkout-com`](https://github.com/AntelopeJS/checkout-com) · [`payment-subscriptions`](https://github.com/AntelopeJS/payment-subscriptions) |

<!-- antelopejs-framework-modules:end -->

## License

[Apache-2.0](LICENSE)
