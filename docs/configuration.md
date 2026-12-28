---
title: Configuration
description: Every option that construct accepts, with its default on PostgreSQL, MySQL, MariaDB, SQLite and SQL Server and what it does.
mode: reference
---

Every option that `construct` accepts, and what each one does. [One database per instance](#one-database-per-instance) covers `instanceDatabases` in full.

```typescript fragment
{
    url: "postgres://app@localhost:5432/my_project",
    mode: "owned",
    migrations: "safe",
    pool: { max: 20 },
}
```

| Key                    | Default on PostgreSQL                                                           | Default on MySQL and MariaDB             | Default on SQLite                                                    | Default on SQL Server                                                       | What it sets                                                                              |
| ---------------------- | ------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `mode`                 | `"owned"`                                                                       | same                                     | same                                                                 | same                                                                        | `"owned"` creates and converges the tables. `"external"` serves tables that already exist |
| `url`                  | `postgres://postgres@localhost:5432/antelopejs`, when `dialect` is `"postgres"` | `mysql://root@localhost:3306/antelopejs` | `sqlite:antelopejs.db`, when `dialect` is `"sqlite"`                 | `sqlserver://sa@localhost:1433/antelopejs`, when `dialect` is `"sqlserver"` | Connection string. Its scheme names the engine                                            |
| `dialect`              | `"auto"`                                                                        | same                                     | same                                                                 | same                                                                        | `"auto"`, `"postgres"`, `"mysql"`, `"mariadb"`, `"sqlite"` or `"sqlserver"`               |
| `migrations`           | `"safe"`                                                                        | same                                     | same                                                                 | same                                                                        | `"safe"` or `"destructive"`                                                               |
| `schemaPrefix`         | `""`                                                                            | same                                     | same                                                                 | same                                                                        | Prefix of each PostgreSQL schema name, or of each table name on the other engines         |
| `cursorBatchSize`      | `1000`                                                                          | `100`                                    | `1000`                                                               | `1000`                                                                      | The most rows one read of a cursor hands over                                             |
| `cursorIdleTimeoutMs`  | `60000`                                                                         | same                                     | same                                                                 | same                                                                        | How long an open cursor may go without a read before the module reclaims it               |
| `maxOpenCursors`       | none, so a cursor past `pool.max` waits for a connection                        | half of `pool.connectionLimit`, so `5`   | none, so a cursor past `pool.connectionLimit` waits for a connection | none, so a cursor past `pool.connectionLimit` waits for a connection        | How many cursors may be open at once                                                      |
| `statementTimeoutMs`   | none                                                                            | same                                     | refused above 0                                                      | none                                                                        | How long a statement may run                                                              |
| `changeRetentionMs`    | `300000`                                                                        | same                                     | same                                                                 | same                                                                        | How long a change event stays readable                                                    |
| `changeBatchSize`      | `256`                                                                           | same                                     | same                                                                 | same                                                                        | Change events read per round trip                                                         |
| `changePollIntervalMs` | `5000`                                                                          | `100`                                    | `100`                                                                | `100`                                                                       | How often a feed looks for changes it was not told of                                     |
| `pool`                 | `{}`                                                                            | same                                     | same                                                                 | same                                                                        | Options of the engine's client library                                                    |
| `catalog`              | `{}`                                                                            | same                                     | same                                                                 | same                                                                        | External mode only: `{ enabled?: boolean }`                                               |
| `instanceDatabases`    | none                                                                            | same                                     | refused                                                              | none                                                                        | External mode only: a database of the server for each schema instance                     |

## Which engine the module speaks to

The module reads the engine from the scheme of `url`:

| Scheme                                      | Engine                                         | Client library                                       |
| ------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------- |
| `postgres://`, `postgresql://`, `socket://` | PostgreSQL                                     | [`pg`](https://node-postgres.com)                    |
| `mysql://`, `mariadb://`                    | MySQL or MariaDB, as the server's version says | [`mysql2`](https://github.com/sidorares/node-mysql2) |
| `sqlite:`, `file:`                          | SQLite                                         | `node:sqlite`, part of Node.js                       |
| `sqlserver://`, `mssql://`                  | SQL Server                                     | [`tedious`](https://github.com/tediousjs/tedious)    |

- `dialect` overrides the scheme. Set it when the URL has another scheme. Without it, such a URL fails `construct` with an error that lists the schemes.
- With `dialect: "auto"` and a MySQL or MariaDB URL, the module reads `SELECT VERSION()` on its first connection. It picks `"mariadb"` for a version that names MariaDB, and `"mysql"` for any other. `"mysql"` and `"mariadb"` skip that read. See [MariaDB](./engines/mariadb.md).
- With neither `url` nor `dialect`, an owned instance connects to the MySQL default URL. To use the PostgreSQL default URL, set `dialect: "postgres"`.
- The module loads the client library of that engine only. A PostgreSQL project never loads `mysql2`, a MySQL or MariaDB project never loads `pg`, and neither loads `tedious`, which is SQL Server's. A SQLite project loads none of the three.

## Options on every engine

- The account in `url` needs the rights that [the README](../README.md#what-the-account-needs) lists.
- `construct` opens the pool and checks one connection, so a bad configuration fails at startup, not on the first query. An external instance where the catalog answers is the exception. See [A connection that fails at startup](./external-mode.md#a-connection-that-fails-at-startup).
- `mode: "external"` serves tables in a database the module does not own. See [External mode](./external-mode.md). It refuses `schemaPrefix`, `migrations` and the three `change*` options by name, because none of them applies there. It also refuses an empty or missing `url`.
- `migrations` controls how far registration may go. See [Schema convergence](./storage.md#schema-convergence).
- `schemaPrefix` is for several applications that share one database. It is also part of the key that the instance registry and the convergence locks use.
- `cursorBatchSize`, `cursorIdleTimeoutMs`, `maxOpenCursors` and the three `change*` options are refused unless they are positive safe integers. `statementTimeoutMs` is refused unless it is a non-negative safe integer of at most 31,536,000,000, one year. SQLite refuses one above 0. A `cursorIdleTimeoutMs` or `changePollIntervalMs` above 2,147,483,647, about 24.8 days, counts as that many, and so does a `statementTimeoutMs` on PostgreSQL and SQL Server. Several of them reach statement text as literals, which is why `construct` validates them.
- A cursor holds a pooled connection for as long as it is open. `maxOpenCursors` caps the open cursors, so iterations cannot take every connection. A cursor past the cap is refused with a message that names the setting. Without a cap, the default on PostgreSQL, SQLite and SQL Server, a cursor past the pool waits until another finishes or is reclaimed, and so does any other statement, except one outside a transaction on SQLite. Set `pool.max`, or `pool.connectionLimit` on SQLite and SQL Server, above the number of cursors you read at once.
- A `for await` receives `cursorBatchSize` rows per read, and `cursorIdleTimeoutMs` runs from one read to the next. The loop has that long to work through one batch: 600 ms per row with the defaults of MySQL and MariaDB, 60 ms with the others. For slower work per row, lower `cursorBatchSize` or raise `cursorIdleTimeoutMs`.
- A statement that waits more than 10 s for a pooled connection logs a warning that names both causes: every connection checked out, or a server that does not answer.
- `changeRetentionMs` is a contract, not a tuning value. It sets how long a consumer may stall before its feed is ended. See [Change feeds](./change-feeds.md).
- `catalog.enabled` turns the catalog of an external instance on or off. Unset, the catalog follows the project's development mode. See [The catalog](./external-mode.md#the-catalog).
- `instanceDatabases` makes a schema instance name a database of the server. See [One database per instance](#one-database-per-instance).

## Options on PostgreSQL

- `pool` takes the options of [`pg.Pool`](https://node-postgres.com/apis/pool), except `types`, which the module sets itself. An option you leave out keeps the default of `pg`: `max: 10`, `idleTimeoutMillis: 10000` and `connectionTimeoutMillis: 0`. With the last one, a statement waits for a free connection without a deadline. An `onConnect` runs once on each pooled connection, before the module pins the session.
- A parameter in the URL wins over the same setting in `pool`. A `pool.connectionString` replaces `url`. The connection that [listens for changes](./engines/postgresql-change-feeds.md#delivery) opens with the same options.
- The `ssl` setting must be one `pg` can use. In a URL that is `ssl=true`, `1`, `0`, empty or `no-verify`, or an `sslmode`. In `pool.ssl` it is `true`, `false` or an object of TLS options. Anything else, such as `ssl=false` in the URL, `pool.ssl: "false"` or `pool.ssl: 1`, fails `construct` with an error that names the value and where it comes from, because `pg` would otherwise end the process when the server accepts TLS. For no TLS, write `ssl=0` or `sslmode=disable`.
- Every connection is pinned to `TimeZone = 'UTC'` and `DateStyle = 'ISO, MDY'` before its first use.
- `statementTimeoutMs` becomes the connection's `statement_timeout`, which bounds reads and writes. On a cursor, it bounds each batch. Schema convergence runs without it, because one `CREATE INDEX` can take longer than a query should.
- `changePollIntervalMs` is a fallback. The server [announces each change](./engines/postgresql-change-feeds.md#delivery) to the feeds.
- When PostgreSQL refuses a read because it has no shared memory left for parallel workers, the module sends that read once more without them, so it answers but takes longer. This does not apply to a write, a cursor or a read inside a transaction. Docker gives a container 64 MB of `/dev/shm`. A larger `shm_size` keeps the parallel plan.

## Options on MySQL and MariaDB

- `pool` takes the options of the [`mysql2` pool](https://sidorares.github.io/node-mysql2/docs#using-connection-pools). A connection setting in `pool` wins over the same one in the URL. An option you leave out keeps the default of `mysql2`: `connectionLimit: 10`, `waitForConnections: true`, `queueLimit: 0`, `connectTimeout: 10000` and `idleTimeout: 60000`. With `waitForConnections: true` and `queueLimit: 0`, a statement waits for a free connection without a deadline.
- `pool` refuses the options the module sets itself, because the module's decoding and statements depend on them: `charset`, `timezone`, `jsonStrings`, `dateStrings`, `supportBigNumbers`, `bigNumberStrings`, `decimalNumbers`, `typeCast`, `namedPlaceholders`, `rowsAsArray`, `nestTables`, `multipleStatements`, `flags`, `maxPreparedStatements`, `resetOnRelease`, `uri`, `charsetNumber` and `queryFormat`. Connection limits, timeouts, TLS and `connectAttributes` are yours to set.
- A change feed needs `SUPER` or a server with `log_bin_trust_function_creators = 1` besides the account's other rights, as [Change feeds](./change-feeds.md#what-the-account-needs) explains.
- Every connection runs one session pin before its first statement, and a connection whose pin fails is destroyed, never handed out. The pin is `SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin` (`utf8mb4_nopad_bin` on MariaDB, which also sets `group_concat_max_len` and `max_error_count` to their largest values, `max_sort_length` to 16,384 bytes and `sort_buffer_size` to at least 2 MiB), `time_zone = '+00:00'`, `sql_mode = 'STRICT_ALL_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,NO_ENGINE_SUBSTITUTION'`, `lc_messages = 'en_US'` and, on MySQL, `autocommit = 1`. Literals and bound values then compare as the columns do, a date reads the same way whatever the server's time zone is, a value a column cannot hold fails its statement, and the server's messages that the module parses stay in English.
- A read or a cursor whose statement fails with `Out of sort memory` runs it again on its connection under a sort buffer four times larger each time, up to `max_allowed_packet`, then puts the connection's buffer back. MySQL sorts a JSON column's whole stored value with each row, a `GROUP BY` that collects one included, and its 256 KiB default holds no row of a document stored larger than that. Every other statement keeps the server's sort buffer. A read that retries spends at most four times the least buffer that holds its largest row, at most `max_allowed_packet` per connection. Each attempt of a read gets the whole `statementTimeoutMs`; a cursor's attempts run uncapped, as a cursor does.
- A cursor streams its rows. On MariaDB, a cursor whose query calls a JSON function or an aggregate, such as a `map()`, `pluck()`, `merge()`, `distinct()` or `union()`, has the server compute its whole result before it sends the first row. The cursor fails before it hands over any row when the result holds a row read wrong: a walk cut at `max_allowed_packet`, or, on MariaDB 11.8, a document nested deeper than the server builds or a `merge()` that [MariaDB 11.8 refuses as nested too deep](./engines/mariadb-queries.md#repeated-keys). Such a cursor waits for the whole result before its first row, and the server keeps the result in a temporary table until the cursor ends. When the server raised only warnings that no read fails on, such as for a sort by a text longer than `max_sort_length`, the query runs a second time. That run, and one before it that counts the warnings again, read one InnoDB snapshot in a read-only transaction, so a write between them cannot trade a harmless warning for a cut or a too-deep document. The transaction ends when the result has ended whole, and holds the tables' metadata locks until then. A cursor that reads only columns streams its rows as the server reads them. On MariaDB a read finds a cut or a document nested too deep among the 65,535 warnings that `max_error_count` lists, and misses one listed past them. A cursor whose statement raised more warnings than that fails, since it cannot tell them harmless. A comparison of JSON numbers past the doubles raises no warning, so a read over them stays within that list.
- `statementTimeoutMs` becomes the session's `max_execution_time`, which MySQL applies to `SELECT` statements only. On MariaDB it becomes `max_statement_time`, which applies to every statement, so the module lifts it for each write and DDL statement with `SET STATEMENT max_statement_time = 0 FOR`. Writes and DDL run without it on both. `0` leaves reads unbounded, and unset keeps the server's own limit. A cursor reads on a connection where the timeout is lifted, because the server counts a streaming `SELECT` as running until its last row is read, and restores it when it gives the connection back.
- `changePollIntervalMs` bounds how late a feed sees a write committed by another process. A write committed by this process wakes the feeds at once.

## Options on SQLite

`pool` takes `lockTimeoutMs` and `connectionLimit`, and refuses any other option by name. [SQLite](./engines/sqlite.md#the-url-and-the-options) covers both, and the forms of the URL.

## Options on a SQL Server database

`pool` takes `connectionLimit` and the options of `tedious` that say how the server is reached, and refuses any other by name. [SQL Server](./engines/sqlserver.md#the-url-and-the-options) lists them, and the parameters of the URL. `statementTimeoutMs` bounds reads and writes. The module counts the time itself and asks the server to stop the statement. A cursor and schema convergence run without it.

## One database per instance

Some applications keep each tenant in a database of its own. The tenants' databases hold the same tables, and a central database lists the tenants. With `instanceDatabases`, a schema instance of an [external instance](./external-mode.md) names one of those databases:

```typescript fragment
{
    mode: "external",
    url: "postgres://dms_reader@db:5432/tenant_template",
    instanceDatabases: {
        database: "tenant-{instance}",
        list: { database: "central", query: "SELECT id FROM tenants" },
        maxOpenPools: 10,
        poolIdleMs: 60000,
    },
}
```

`schema.instance("acme").table("orders")` then reads the database `tenant-acme`, on the server and with the account of `url`. The default instance reads the database of `url`.

| Key             | Default               | What it sets                                                                                   |
| --------------- | --------------------- | ---------------------------------------------------------------------------------------------- |
| `database`      | none, required        | The name of an instance's database. `{instance}` stands for the instance id, and must be there |
| `list.query`    | none, required        | A statement whose first column answers one instance id a row                                   |
| `list.database` | the database of `url` | The database `list.query` runs in                                                              |
| `maxOpenPools`  | `10`                  | How many databases may have a pool open at once, the one of `url` left out                     |
| `poolIdleMs`    | `60000`               | How long a database keeps its pool after its last statement                                    |

The setting is refused in owned mode, where every instance is in the database of `url`. It is also refused on SQLite, whose URL names one file and no server.

### Which instances exist

- `listInstances` runs `list.query` and answers its ids. A row that holds SQL NULL names none.
- **An id that `list.query` does not answer is refused before anything connects**, so an id a caller sends never becomes the name of an arbitrary database.
- The module keeps the list for 30 seconds. It reads the list again for an id that is not in it, at most once a second. A tenant you add is served at its first query, and one you remove is refused at the latest 30 seconds later.
- `createInstance` and `destroyInstance` stay refused.

### Every database holds the same tables

Registration checks the schema against the catalog of the database of `url`. Before the first statement in an instance's database, the module looks up each table of the schema there. It refuses the instance when a table or a column is missing, when a column has another type, or when a table has another key. The message names the database and every difference. A column's `DEFAULT` and a table's indexes may differ, and the module uses those of the instance's database. Extra columns and tables do not count, and the other instances keep answering.

A refused database is looked at again after 30 seconds. One that passed is looked at again once no statement used it for `poolIdleMs`.

### One statement reads one database

A query whose joins or subqueries name two instances is refused, and so is `CROSS_INSTANCE`. The [catalog](./external-mode.md#the-catalog) describes the database of `url` only.

### Pools on PostgreSQL and SQL Server

A connection to PostgreSQL or to SQL Server reads one database, so each instance database gets a pool of its own on its first use, with the options of `pool`. The server sees at most `maxOpenPools` times `pool.max` connections for instances, or `pool.connectionLimit` on SQL Server, beside those of the pool of `url`.

- With `maxOpenPools` pools open, a statement for another database closes the pool that has been idle longest and takes its place.
- The pool that takes the place opens once the other has closed its connections. When the server has not closed its side of them after 5 seconds, the module cuts them and logs a warning.
- `maxOpenPools` counts the pools the module holds. SQL Server may list a session a few milliseconds after its connection closed, and at times for 200 ms, so its views can show the databases of more pools for that long.
- While every pool is in use, the statement waits. It fails after 30 seconds with a message that names the setting. A cursor uses its pool until you have read it to its end or closed it.
- `list.database` takes one of the pools while `list.query` runs there.

### Databases on MySQL and MariaDB

A connection to MySQL or MariaDB reads every database of the server, so instances use the pool of `url`, and `maxOpenPools` has no effect.

A schema id names a database there. `instanceDatabases` replaces the database of `url` with the one of the instance, so `url` must name a database, and only the schema of that name has instances. A named instance of another schema is refused.

### What the account needs

Give the account the [grants of external mode](./external-mode.md#the-account-to-connect-with) in every instance database, and `SELECT` on what `list.query` reads. On PostgreSQL it also needs `CONNECT` on each database, and on SQL Server a user in each.

### What is refused

| What you did                                                                 | Message                                                                                                                                                      |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Set it in owned mode                                                         | `instanceDatabases cannot be set with mode "owned": an owned instance keeps every schema instance in the database of its url`                                |
| Set it on SQLite                                                             | `instanceDatabases cannot be set on SQLite: its url names one database file, and no server that holds others`                                                |
| Left `{instance}` out of `database`                                          | `instanceDatabases.database must be a database name holding {instance}, received {value}`                                                                    |
| Left `list.query` out                                                        | `instanceDatabases.list.query must be a statement answering one instance id a row: without it an id could name any database of the server`                   |
| Read an instance that `list.query` does not answer                           | `Instance '{id}' is not one that instanceDatabases.list.query answers, so it names no database`                                                              |
| PostgreSQL and SQL Server: read an instance whose database a URL cannot name | `'{database}' cannot be the database of a connection URL, which would name another one`                                                                      |
| Read an instance whose tables differ                                         | `Instance '{id}' reads database '{database}', which does not hold schema '{schema}' as it was registered: {differences}`                                     |
| Named two instances in one query                                             | `A query reads instance '{id}' and instance '{other}': with instanceDatabases every instance is a database of its own, and one statement reads one database` |
| Read `CROSS_INSTANCE`                                                        | `A query cannot read CROSS_INSTANCE: with instanceDatabases every instance is a database of its own, and one statement reads one database`                   |
| Waited 30 seconds for a pool                                                 | `no instance pool became free in 30000 ms: the {maxOpenPools} that instanceDatabases.maxOpenPools allows are all in use, …`                                  |
