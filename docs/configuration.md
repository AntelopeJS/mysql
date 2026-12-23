---
title: Configuration
description: Every option that construct accepts, with its default on PostgreSQL, MySQL, MariaDB and SQLite and what it does.
mode: reference
---

Every option that `construct` accepts, and what each one does.

```typescript fragment
{
    url: "postgres://app@localhost:5432/my_project",
    mode: "owned",
    migrations: "safe",
    pool: { max: 20 },
}
```

| Key                    | Default on PostgreSQL                                                           | Default on MySQL and MariaDB             | Default on SQLite                                                    | What it sets                                                                              |
| ---------------------- | ------------------------------------------------------------------------------- | ---------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `mode`                 | `"owned"`                                                                       | same                                     | same                                                                 | `"owned"` creates and converges the tables. `"external"` serves tables that already exist |
| `url`                  | `postgres://postgres@localhost:5432/antelopejs`, when `dialect` is `"postgres"` | `mysql://root@localhost:3306/antelopejs` | `sqlite:antelopejs.db`, when `dialect` is `"sqlite"`                 | Connection string. Its scheme names the engine                                            |
| `dialect`              | `"auto"`                                                                        | same                                     | same                                                                 | `"auto"`, `"postgres"`, `"mysql"`, `"mariadb"` or `"sqlite"`                              |
| `migrations`           | `"safe"`                                                                        | same                                     | same                                                                 | `"safe"` or `"destructive"`                                                               |
| `schemaPrefix`         | `""`                                                                            | same                                     | same                                                                 | Prefix of each PostgreSQL schema name, or of each table name on the other engines         |
| `cursorBatchSize`      | `1000`                                                                          | `100`                                    | `1000`                                                               | The most rows one read of a cursor hands over                                             |
| `cursorIdleTimeoutMs`  | `60000`                                                                         | same                                     | same                                                                 | How long an open cursor may go without a read before the module reclaims it               |
| `maxOpenCursors`       | none, so a cursor past `pool.max` waits for a connection                        | half of `pool.connectionLimit`, so `5`   | none, so a cursor past `pool.connectionLimit` waits for a connection | How many cursors may be open at once                                                      |
| `statementTimeoutMs`   | none                                                                            | same                                     | refused above 0                                                      | How long a statement may run                                                              |
| `changeRetentionMs`    | `300000`                                                                        | same                                     | same                                                                 | How long a change event stays readable                                                    |
| `changeBatchSize`      | `256`                                                                           | same                                     | same                                                                 | Change events read per round trip                                                         |
| `changePollIntervalMs` | `5000`                                                                          | `100`                                    | `100`                                                                | How often a feed looks for changes it was not told of                                     |
| `pool`                 | `{}`                                                                            | same                                     | same                                                                 | Options of the engine's client library                                                    |
| `catalog`              | `{}`                                                                            | same                                     | same                                                                 | External mode only: `{ enabled?: boolean }`                                               |

## Which engine the module speaks to

The module reads the engine from the scheme of `url`:

| Scheme                                      | Engine                                         | Client library                                       |
| ------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------- |
| `postgres://`, `postgresql://`, `socket://` | PostgreSQL                                     | [`pg`](https://node-postgres.com)                    |
| `mysql://`, `mariadb://`                    | MySQL or MariaDB, as the server's version says | [`mysql2`](https://github.com/sidorares/node-mysql2) |
| `sqlite:`, `file:`                          | SQLite                                         | `node:sqlite`, part of Node.js                       |

- `dialect` overrides the scheme. Set it when the URL has another scheme. Without it, such a URL fails `construct` with an error that lists the schemes.
- With `dialect: "auto"` and a MySQL or MariaDB URL, the module reads `SELECT VERSION()` on its first connection. It picks `"mariadb"` for a version that names MariaDB, and `"mysql"` for any other. `"mysql"` and `"mariadb"` skip that read. See [MariaDB](./mariadb.md).
- With neither `url` nor `dialect`, an owned instance connects to the MySQL default URL. To use the PostgreSQL default URL, set `dialect: "postgres"`.
- The module loads the client library of that engine only. A PostgreSQL project never loads `mysql2`, a MySQL or MariaDB project never loads `pg`, and a SQLite project loads neither.

## Options on every engine

- The account in `url` needs the rights that [the README](../README.md#what-the-account-needs) lists.
- `construct` opens the pool and checks one connection, so a bad configuration fails at startup, not on the first query. An external instance where the catalog answers is the exception. See [A connection that fails at startup](./external-mode.md#a-connection-that-fails-at-startup).
- `mode: "external"` serves tables in a database the module does not own. See [External mode](./external-mode.md). It refuses `schemaPrefix`, `migrations` and the three `change*` options by name, because none of them applies there. It also refuses an empty or missing `url`.
- `migrations` controls how far registration may go. See [Schema convergence](./storage.md#schema-convergence).
- `schemaPrefix` is for several applications that share one database. It is also part of the key that the instance registry and the convergence locks use.
- `cursorBatchSize`, `cursorIdleTimeoutMs`, `maxOpenCursors` and the three `change*` options are refused unless they are positive safe integers. `statementTimeoutMs` is refused unless it is a non-negative safe integer of at most 31,536,000,000, one year. SQLite refuses one above 0. Several of them reach statement text as literals, which is why `construct` validates them.
- A cursor holds a pooled connection for as long as it is open. `maxOpenCursors` caps the open cursors, so iterations cannot take every connection. A cursor past the cap is refused with a message that names the setting. Without a cap, the default on PostgreSQL and SQLite, a cursor or any other statement past the pool waits until a cursor finishes or is reclaimed. Set `pool.max` above the number of cursors you read at once.
- A `for await` receives `cursorBatchSize` rows per read, and `cursorIdleTimeoutMs` runs from one read to the next. The loop has that long to work through one batch: 60 ms per row with the defaults of PostgreSQL and SQLite, 600 ms with the others. For slower work per row, lower `cursorBatchSize` or raise `cursorIdleTimeoutMs`.
- A statement that waits more than 10 s for a pooled connection logs a warning that names both causes: every connection checked out, or a server that does not answer.
- `changeRetentionMs` is a contract, not a tuning value. It sets how long a consumer may stall before its feed is ended. See [Change feeds](./change-feeds.md).
- `catalog.enabled` turns the catalog of an external instance on or off. Unset, the catalog follows the project's development mode. See [The catalog](./external-mode.md#the-catalog).

## Options on PostgreSQL

- `pool` takes the options of [`pg.Pool`](https://node-postgres.com/apis/pool), except `types`, which the module sets itself. An option you leave out keeps the default of `pg`: `max: 10`, `idleTimeoutMillis: 10000` and `connectionTimeoutMillis: 0`. With the last one, a statement waits for a free connection without a deadline.
- A parameter in the URL wins over the same setting in `pool`. A `pool.connectionString` replaces `url` for the pool, but not for the connection that [listens for changes](./change-feeds-postgres.md#delivery), which uses `url` alone.
- The `ssl` setting must be one `pg` can use. In a URL that is `ssl=true`, `1`, `0`, empty or `no-verify`, or an `sslmode`. In `pool.ssl` it is `true`, `false` or an object of TLS options. Anything else, such as `ssl=false` in the URL, `pool.ssl: "false"` or `pool.ssl: 1`, fails `construct` with an error that names the value and where it comes from, because `pg` would otherwise end the process when the server accepts TLS. For no TLS, write `ssl=0` or `sslmode=disable`.
- Every connection is pinned to `TimeZone = 'UTC'` and `DateStyle = 'ISO, MDY'` before its first use.
- `statementTimeoutMs` becomes the connection's `statement_timeout`, which bounds reads and writes. On a cursor, it bounds each batch. Schema convergence runs without it, because one `CREATE INDEX` can take longer than a query should.
- `changePollIntervalMs` is a fallback. The server [announces each change](./change-feeds-postgres.md#delivery) to the feeds.
- When PostgreSQL refuses a read because it has no shared memory left for parallel workers, the module sends that read once more without them, so it answers but takes longer. This does not apply to a write, a cursor or a read inside a transaction. Docker gives a container 64 MB of `/dev/shm`. A larger `shm_size` keeps the parallel plan.

## Options on MySQL and MariaDB

- `pool` takes the options of the [`mysql2` pool](https://sidorares.github.io/node-mysql2/docs#using-connection-pools). The URL wins over a connection setting given in both. An option you leave out keeps the default of `mysql2`: `connectionLimit: 10`, `waitForConnections: true`, `queueLimit: 0`, `connectTimeout: 10000` and `idleTimeout: 60000`. With `waitForConnections: true` and `queueLimit: 0`, a statement waits for a free connection without a deadline.
- `pool` refuses the options the module sets itself, because the module's decoding and statements depend on them: `charset`, `timezone`, `jsonStrings`, `dateStrings`, `supportBigNumbers`, `bigNumberStrings`, `decimalNumbers`, `typeCast`, `namedPlaceholders`, `rowsAsArray`, `nestTables`, `multipleStatements`, `flags`, `maxPreparedStatements`, `resetOnRelease`, `uri`, `charsetNumber` and `queryFormat`. Connection limits, timeouts, TLS and `connectAttributes` are yours to set.
- A change feed needs `SUPER` or a server with `log_bin_trust_function_creators = 1` besides the account's other rights, as [Change feeds](./change-feeds.md#what-the-account-needs) explains.
- Every connection runs one session pin before its first statement, and a connection whose pin fails is destroyed, never handed out. The pin is `SET NAMES utf8mb4 COLLATE utf8mb4_0900_bin` (`utf8mb4_nopad_bin` on MariaDB, which also sets `group_concat_max_len` and `max_error_count` to their largest values, `max_sort_length` to 16,384 bytes and `sort_buffer_size` to at least 2 MiB), `time_zone = '+00:00'`, `sql_mode = 'STRICT_ALL_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,NO_ENGINE_SUBSTITUTION'` and `lc_messages = 'en_US'`. Literals and bound values then compare as the columns do, a date reads the same way whatever the server's time zone is, a value a column cannot hold fails its statement, and the server's messages that the module parses stay in English.
- A read or a cursor whose statement fails with `Out of sort memory` runs it again on its connection under a sort buffer four times larger each time, up to `max_allowed_packet`, then puts the connection's buffer back. MySQL sorts a JSON column's whole stored value with each row, a `GROUP BY` that collects one included, and its 256 KiB default holds no row of a document stored larger than that. Every other statement keeps the server's sort buffer. A read that retries spends at most four times the least buffer that holds its largest row, at most `max_allowed_packet` per connection. Each attempt of a read gets the whole `statementTimeoutMs`; a cursor's attempts run uncapped, as a cursor does.
- A cursor streams its rows. On MariaDB, a cursor whose query calls a JSON function or an aggregate, such as a `map()`, `pluck()`, `merge()`, `distinct()` or `union()`, has the server compute its whole result before it sends the first row. The cursor fails before it hands over any row when the result holds a row read wrong: a walk cut at `max_allowed_packet`, or, on MariaDB 11.8, a document nested deeper than the server builds or a `merge()` that [MariaDB 11.8 refuses as nested too deep](./mariadb-repeated-keys.md). Such a cursor waits for the whole result before its first row, and the server keeps the result in a temporary table until the cursor ends. When the server raised only warnings that no read fails on, such as for a sort by a text longer than `max_sort_length`, the query runs a second time. That run, and one before it that counts the warnings again, read one InnoDB snapshot in a read-only transaction, so a write between them cannot trade a harmless warning for a cut or a too-deep document. The transaction ends when the result has ended whole, and holds the tables' metadata locks until then. A cursor that reads only columns streams its rows as the server reads them. On MariaDB a read finds a cut or a document nested too deep among the 65,535 warnings that `max_error_count` lists, and misses one listed past them. A cursor whose statement raised more warnings than that fails, since it cannot tell them harmless. A comparison of JSON numbers past the doubles raises no warning, so a read over them stays within that list.
- `statementTimeoutMs` becomes the session's `max_execution_time`, which MySQL applies to `SELECT` statements only. On MariaDB it becomes `max_statement_time`, which applies to every statement, so the module lifts it for each write and DDL statement with `SET STATEMENT max_statement_time = 0 FOR`. Writes and DDL run without it on both. Unset or `0` leaves reads unbounded. A cursor reads on a connection where the timeout is lifted, because the server counts a streaming `SELECT` as running until its last row is read, and restores it when it gives the connection back.
- `changePollIntervalMs` bounds how late a feed sees a write committed by another process. A write committed by this process wakes the feeds at once.

## Options on SQLite

`pool` takes `lockTimeoutMs` and `connectionLimit`, and refuses any other option by name. [SQLite](./sqlite.md#the-url-and-the-options) covers both, and the forms of the URL.
