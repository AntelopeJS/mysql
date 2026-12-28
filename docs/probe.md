---
title: The connection probe
description: Reference for the probe that signs in to a MySQL, MariaDB, PostgreSQL or SQL Server URL, or opens a SQLite file, and reports what its account may do, outside the AntelopeJS runtime.
mode: reference
---

`@antelopejs/sql/dist/probe` exports `probe`, typed `Probe` by `@antelopejs/interface-database-catalog`. It loads outside the AntelopeJS runtime and reads no module configuration, so a tool can check a URL before any instance is configured with it:

```typescript fragment
const { probe } = require("@antelopejs/sql/dist/probe");
const answer = await probe({
  url: "mysql://dms_client:…@db:3306/sales",
  timeoutMs: 5000,
  signal,
});
```

The URL's scheme picks the engine: `mysql://` and `mariadb://` sign in with `mysql2`, `postgres://`, `postgresql://` and `socket://` with `pg`, `sqlserver://` and `mssql://` with `tedious`, and `sqlite://` and `file://` open a file with `node:sqlite`. The probe loads only the client library of that engine. It refuses a `socket://` URL that names a socket path, as [What the probe sends on PostgreSQL](#what-the-probe-sends-on-postgresql) explains. A URL of no known scheme answers `refused` with `other` and `The URL must start with one of postgres://, postgresql://, socket://, mysql://, mariadb://, sqlite://, file://, sqlserver://, mssql://.`, and nothing connects.

The probe signs in on a connection of its own, runs no statement that writes, and never rejects. It answers one of three outcomes.

## `signed-in`

`user` is the account the server reports: `CURRENT_USER()` on MySQL and MariaDB, such as `dms_client@%`, `current_user` on PostgreSQL, and `USER_NAME()` on SQL Server. SQLite has no accounts, so its answer has no `user`. `latencyMs` is the time the first query took, rounded up.

`canRead` and `canWrite` come from the relations the catalog's `ListRelations` sees, each decided as the catalog decides it. The account reads when it may `SELECT` from any relation as a whole, or sees none. A relation it may read on some columns only does not count. It writes when it may `INSERT`, `UPDATE` or `DELETE` in any relation, or when it may create a table in the database, so an empty database it may build in is not read-only.

- On MySQL and MariaDB, the probe asks the server to prepare a `CREATE TABLE` and never runs it. `INSERT` and `UPDATE` count only on a relation it may read. A URL with no database answers `unreadable: "no-database-named"`.
- On PostgreSQL, creating counts through `CREATE` on the database, which lets the account create a schema, or through `CREATE` on a schema other than `information_schema` and the `pg_*` ones. The probe reads these privileges and creates nothing. A database whose `public` schema still grants `CREATE` to `PUBLIC`, as older PostgreSQL releases did by default, makes every account `canWrite` until `REVOKE CREATE ON SCHEMA public FROM PUBLIC`.
- On SQL Server, creating counts through `CREATE TABLE` on the database with `ALTER` on one of its schemas. The probe reads these rights and creates nothing.
- On SQLite, the account is the process: `canRead` is always `true`, and `canWrite` says whether the process may write the file. A database in memory answers both, with a `latencyMs` of 0.

A server error after the sign-in answers `canRead: false`, `canWrite: false` and `unreadable: "cannot-list"`, with the account's `user` and `latencyMs`. On MySQL and MariaDB, that is an error that refuses or fails the listing, or that says the server could not take up a relation's check. On PostgreSQL and SQL Server, it is any server error.

## `refused`

The server turned the sign-in down, or the probe refused the URL before it connected. `refusal` says why:

| `refusal`          | MySQL and MariaDB                                       | PostgreSQL                                   | SQL Server                                                                                                 |
| ------------------ | ------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `credentials`      | `ER_ACCESS_DENIED_ERROR`, when the URL gives a password | `28P01`                                      | `ELOGIN`                                                                                                   |
| `sign-in-required` | `ER_ACCESS_DENIED_ERROR`, when the URL gives none       | the server asks for a password the URL lacks | never                                                                                                      |
| `host`             | `ER_HOST_NOT_PRIVILEGED`                                | `28000`                                      | never                                                                                                      |
| `database`         | `ER_BAD_DB_ERROR`                                       | `3D000`                                      | `ELOGIN`, whose message says that the database cannot be opened. The server does not say whether it exists |
| `database-denied`  | `ER_DBACCESS_DENIED_ERROR`                              | `42501`, no `CONNECT` on the database        | never                                                                                                      |
| `other`            | any other `ER_*`, and the cases below                   | any other server error, and the cases below  | a certificate the machine does not trust, and the cases below                                              |

On MySQL and MariaDB, `other` also covers a server that greets the probe and then asks for what it does not give: the password in clear, an authentication plugin `mysql2` lacks, TLS it does not offer, or a certificate that fails. A URL option the probe does not take answers `other` before the probe connects.

On SQLite, `database` stands for a path with nothing at it and for a file that is not a database, and `other` for any other failure to open it. The probe never creates the file, though an owned instance would.

## `unreachable`

No server answered. That covers a wrong host or port, a socket path nothing listens on, a connection cut after the sign-in, and a step that took longer than `timeoutMs`. `timeoutMs` bounds the connect and each statement, but not the read of the session id that follows a SQL Server sign-in, which only `signal` ends.

A SQLite URL answers it only when `signal` aborts. The probe opens and reads the file in one step, which neither `timeoutMs` nor `signal` can stop. While another program writes the file, the probe tries that step again, for up to `timeoutMs`.

When `signal` aborts before the probe has answered, the probe shuts its sockets at once and answers `{ outcome: "unreachable", message: "The probe was aborted." }`, whatever the server has said so far. It opens nothing for a signal that has already aborted. Once the probe has answered, it says goodbye and shuts its socket, even when the server ignores the goodbye.

## What the probe sends on MySQL and MariaDB

The driver runs in a worker thread of the probe's own, so nothing a server sends can end the calling process.

The probe signs in with the user name and password of the URL and nothing else. `mysql2` reads no environment variable such as `MYSQL_PWD` and no option file such as `~/.my.cnf`. The probe never sends a password in clear: a server that switches to `mysql_clear_password` is refused, whatever the URL's `enableCleartextPlugin`. It reads no local file a server asks for with `LOAD DATA LOCAL INFILE`. Of the URL's query options, the probe keeps only what changes how the connection is made:

- `socketPath`, as text.
- `localAddress`, as an IP address.
- `ssl`, so a URL that asks for TLS gets it. That is either the name of one of `mysql2`'s TLS profiles, or an object of `ca` (PEM text, which `mysql2` passes to TLS and never opens as a path), `rejectUnauthorized`, `verifyIdentity`, `minVersion`, `maxVersion` and `ciphers` only.
- `serverPublicKey`, as text: the server's RSA public key in PEM, which encrypts the password without fetching the key.
- `allowPublicKeyRetrieval`, as `true` or `false`: whether the probe may fetch the server's RSA public key over a connection without TLS.

A MySQL account that signs in with `caching_sha2_password` or `sha256_password` needs one of `ssl`, `serverPublicKey` or `allowPublicKeyRetrieval=true` over TCP, the first time the server checks its password. Without one, the probe answers `refused` with `other` and a message that names the three. See [MySQL without TLS](../README.md#mysql-without-tls).

It refuses an `ssl` of any other kind. That includes one that presents a client certificate (`cert`, `key`, `pfx` or `passphrase`), a credential beside the URL's user and password. It also includes a profile named after a property every object has, such as `__proto__`, on which `mysql2` would write over `Object.prototype`.

It takes out of the URL every option it sets itself, such as `rowsAsArray` or `connectTimeout`. It also takes out every option that only tunes the driver, the transport or a pool, such as `compress`, `connectAttributes` or `connectionLimit`. It refuses `infileStreamFactory`, `authPlugins`, `authSwitchHandler`, `isServer`, `queryFormat`, `insecureAuth`, `debug`, `Promise`, the extra passwords `password1` to `password3` and `passwordSha1`, and any option `mysql2` does not take.

A `socketPath` in the URL's query is connected to in place of its host and port. Over a local socket, the server may sign the probe in as the OS user the project runs as, whatever user and password the URL gives, so `user` is always the account the server reports, never the URL's. A socket path that nothing answers at answers the same message whatever is at the path.

## What the probe sends on PostgreSQL

The probe signs in to the host the URL names with the user name and password the URL carries, and nothing else. It refuses these URLs as `other` before it connects:

- A URL with a control character, no user or no host, which `pg` would complete from `PGUSER`, the OS user name or `PGHOST`.
- A URL whose host is a Unix socket, which is a path that starts with `/`. The host part, the `host` parameter or a `socket://` URL can name one. A server can sign a local socket in as the OS user of the probing process, whatever password the URL gives. The `url` of an instance can still name a socket.
- A URL that `pg` cannot parse, or whose port is no number from 0 to 65535. The answer is not `unreachable`, because no server was asked.
- A URL with `sslcert` or `sslkey`, a client certificate of the probing host, or `sslrootcert`, a CA file whose read no time bound can stop. The probe reads no file of the probing host.
- A URL whose `ssl` is none of `true`, `1`, `0`, empty or `no-verify`, which `pg` fails on once the server accepts TLS.

A password the URL lacks is never taken from `PGPASSWORD`, `PGPASSFILE` or `~/.pgpass`, so the probing process's own secret never reaches the host the URL names. Every other connection option of the URL is kept, as the driver's pool reads it.

The probe sets `query_timeout`, `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` to `timeoutMs`, whatever the URL says, and opens no replication session. The relation listing runs in a read-only transaction, so a `search_path` from the URL's `options` cannot make it write. Once it has answered, the probe shuts a socket that the server has not closed 250 ms later.
