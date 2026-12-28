---
title: External mode
description: Reference for serving the existing tables of a MySQL, MariaDB, PostgreSQL, SQLite or SQL Server database that the module does not own, from registration and values to writes, refusals and the catalog.
mode: reference
---

`mode: "external"` points the module at tables that already exist, in a database it does not own, and reads and writes their rows. It never changes the structure of that database.

```typescript fragment
{
    mode: "external",
    url: "mysql://dms_reader@client-db:3306/erp",
}
```

The URL's scheme picks the engine, [as in owned mode](./configuration.md#which-engine-the-module-speaks-to).

`url` is required. An external instance without one, or with an empty one, refuses to construct. It does not fall back to the default of the owned mode. Projects usually set it through `envOverrides`, so the credentials stay out of the repository:

```typescript fragment
envOverrides: { ERP_DATABASE_URL: "modules.sql-erp.config.url" },
```

A project that needs both kinds of table runs two instances of this module, one owned and one external. It pins each consumer to one instance through `importOverrides`.

This page names what is specific to MySQL and MariaDB. [PostgreSQL](./engines/postgresql.md#external-mode), [SQLite](./engines/sqlite.md#external-mode) and [SQL Server](./engines/sqlserver.md#external-mode) have sections of their own.

## The schema mirrors the database

Nothing is mapped. The declaration uses the database's own names, verbatim:

- The schema id is the MySQL or MariaDB database, the PostgreSQL or SQL Server schema, or the name of the SQLite file without its extension: `RegisterSchema("sales")`. On MySQL and MariaDB, this is the one place where a schema id names a database. An owned instance there keeps every table in the URL's database.
- The table id is the table or view: `@RegisterTable("accounts", "sales")`.
- A field is a column: `@Field("string") declare first_name: string`.

The module quotes names as they are, and never prefixes or shortens them. Messages name a relation the same way: `` `sales`.`accounts` `` on MySQL and MariaDB, `"sales"."accounts"` on PostgreSQL.

## What registration does

Registration reads the engine's catalog once per declared table. On MySQL and MariaDB, it reads `information_schema` and prepares a `SELECT *` of the table without running it, and on MariaDB it also runs `SHOW CREATE TABLE`. It runs no DDL, creates no bookkeeping table, installs no trigger, and keeps no change log. A refusal here fails the schema's registration, so every query on the schema fails with the same message from startup. These declarations fail:

- A declared table that does not exist, or that the account cannot see.
- A table the account may read only some columns of.
- A declared field whose column does not exist.
- A declared type that the column cannot be read as, such as `number` over a `VARCHAR`, and a column of a type no field type reads, such as `BLOB` or `GEOMETRY` on MySQL, or `bytea` on PostgreSQL.

On MySQL and MariaDB, registration reads privileges as the server works them out for the session. That covers grants made globally, on the database, on the table or on columns, both to the account and to the roles enabled for the session. A role a role holds counts too. A role counts only while it is enabled, so make it a default role of the account (`SET DEFAULT ROLE`). A table is readable when the server would prepare `SELECT *` on it. [The PostgreSQL page](./engines/postgresql.md#the-account-and-its-grants) says how the module reads them there.

Registration accepts some pairings with a warning, because reading them loses something. The warning reads `Field '{path}' over {native type} is read lossily: {reason}`. On MySQL and MariaDB, the pairings are these:

| Declared | Column                     | Warning                                                                                |
| -------- | -------------------------- | -------------------------------------------------------------------------------------- |
| `number` | `BIGINT`                   | a BIGINT beyond 2^53 loses precision as a number; declare it string to read it exactly |
| `number` | `DECIMAL`                  | a DECIMAL loses precision as a number; declare it string to read it exactly            |
| `number` | `FLOAT`                    | a FLOAT widened to a number is not the decimal it was written as                       |
| `date`   | `DATETIME`                 | a DATETIME holds no time zone and is read as UTC                                       |
| `date`   | a precision above 3 digits | microseconds are truncated to milliseconds                                             |

Registration also accepts, with a warning, a declared index that no index of the database leads with. The query stays correct, and may be slow.

## Values

The module reads each column as the type that its field declares, the same way whatever the time zone of the server or of the Node.js process. On MySQL and MariaDB, these are the columns each declaration reads:

| Declared                | Columns it reads                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| `string`                | `CHAR`, `VARCHAR`, the `TEXT` types, `ENUM`, `SET`, `TIME`, `YEAR`, the integer types and `DECIMAL` |
| `number`                | the integer types, `TINYINT(1)`, `DECIMAL`, `FLOAT` and `DOUBLE`                                    |
| `boolean`               | `TINYINT(1)`                                                                                        |
| `date`                  | `TIMESTAMP`, `DATETIME` and `DATE`                                                                  |
| `object`, `any`, a list | `JSON`                                                                                              |

Every engine reads values these ways:

- A column without a time zone reads as UTC, and a date as midnight UTC.
- A 64-bit integer or an exact decimal declared `string` reads as its exact text.
- Comparisons, `get`, `getAll`, `lookup` and `orderBy` compare the column in its own type, so the database's indexes serve them. A value that is not valid for the column, such as an unknown enum label or a fraction for an integer, matches nothing. It does not fail the query.
- Sorting follows the column's own order, and an enum sorts in its declared order. A 64-bit integer declared `string` sorts numerically.
- A text column compares in its own collation, as the column does, and so does each text part of a composite `_id`.

These are specific to MySQL and MariaDB:

- A `TIME` or `YEAR` column declared `string` compares and sorts as its text. No index serves it, nor a comparison with a `TINYINT(1)` column declared `boolean`.
- A zero date, `0000-00-00`, or one with a zero month or day, which a server without `NO_ZERO_DATE` may hold, reads as absent on every server version. It satisfies no comparison but `ne`, as an absent value does. `orderBy` sorts the column by its stored value, which keeps the column's index serving the sort. So `0000-00-00` sorts before every real date, while `2024-00-15` sorts between `2023-12-31` and `2024-01-01`, and `2024-05-00` between `2024-04-30` and `2024-05-01`, although each reads as absent. A profile leaves it out of the column's range and months.
- Text the column's character set cannot hold, such as an emoji against a `utf8mb3` or `latin1` column, matches nothing.
- An `ENUM` sorts in its declared order but compares by its label.
- A collation ending in `_ci` ignores case.
- MySQL has no `uuid` type. A `CHAR(36)` key accepts any 36 characters.

## `_id`

Every row of a table with a key answers `_id`, the key as a string, beside the key columns under their own names. Declare it as `@Field("string") declare _id: string`.

- With a single-column primary key, `_id` is its value: `"42"`. A date or a time key reads as the server spells it in UTC, such as `"2026-01-01 10:00:00.123456"` on MySQL and MariaDB.
- With a composite primary key, `_id` is its parts as a JSON array of strings: `["42", "3"]`. It is read as JSON, so every escape JSON defines is understood in it, such as `\n` for a part that holds a newline. An `_id` that is not such an array names no row.
- With no primary key but a unique index over `NOT NULL` columns, that index is the key. If several qualify, the one with the fewest columns wins, then the first by name, and no other is tried. On MySQL and MariaDB, a prefix index and an invisible index never count, and a `FLOAT`, `DOUBLE`, `SET` or `JSON` column is never part of a key.

The module reads a relation with no key without `_id`: a table without a primary key or such an index, and every view. Queries, counts and aggregations work. `get`, and `getAll` without an index or by `_id`, are refused. `_id` reads as absent, and declaring it on such a relation fails registration.

## Writing

`insert`, `update`, `replace` and `delete` work on every relation that has a key. A relation without a key is read-only.

- A payload names declared fields only. The module drops `_instance`, and refuses any other key by name, `_internal` included.
- `_id` and the key columns say which row is written, and the module never assigns them. An `update` whose `_id` names another row writes nothing and answers 0. On `insert`, they are the new row's key.
- A key the database generates may be left out of an `insert`, and the module answers it. It also accepts an explicit value where the database does. On MySQL and MariaDB, only an `AUTO_INCREMENT` key is answered back. A key that only a `DEFAULT` expression such as `UUID()` fills must be given there.
- The database fills generated columns. On MySQL and MariaDB, the module also treats `SET` columns as read-only. `update` and `replace` ignore a value for such a column, so writing back a whole row that you read works. `insert` refuses such a value.
- A field that an `insert` leaves out takes the column's `DEFAULT`. A field that `replace` leaves out or gives as `undefined` takes its `DEFAULT` too, or NULL when it has none, and an identity column keeps its number. A `replace` that changes nothing, defaults included, answers 0. A sequence default counts as a change. `update` clears a field given as `undefined` or `null`.
- The module checks every value it can against its column's type before it writes, and refuses one that does not fit, naming the field. On MySQL and MariaDB, the module checks because the server rounds silently where it could refuse: a string too long for `VARCHAR(n)`, a string an `ENUM` would read as a label's position, such as `"1"` or `" 2"`, unless it is a label itself, a fraction or an out-of-range number for an integer, too many integer digits for a `DECIMAL`, a date out of range for its column, and text the column's character set cannot hold, such as an emoji for a `utf8mb3` column or `日本` for a `latin1` one. Strict mode refuses the rest, and that error is mapped the same way. That includes a string that names no `ENUM` label, which the column's collation decides: under `utf8mb4_0900_ai_ci`, `"red"` names the label `Réd`.
- A column keeps its stored value when the written value equals what a read of it answers. A row read and written back whole therefore loses nothing that a read could not spell, such as a 64-bit integer beyond 2^53 read as a number, or microseconds. A write that changes nothing changes no row and answers 0. Text compares by code point here, whatever the column's collation equates, so writing `"ABC"` over `"Abc"`, `"café"` over `"cafe"` or `"b"` over `"b  "` changes the row. On MySQL and MariaDB, an `ENUM` is the exception, because it stores one of its labels and never the text written. Under a collation that ignores case, writing `"red"` over the label `Red` stores `Red` again, so it answers 0.
- `insert` answers each new row's `_id` in input order, generated keys included, and none for a document a trigger skips. On MySQL and MariaDB, consecutive documents that name the same columns [share one `INSERT`](./engines/mariadb.md#an-insert-of-several-documents), all in one transaction. On PostgreSQL, all the documents go in one statement, unless an upsert omits a required column or repeats a key.
- `update` and `delete` run one statement in a transaction of its own, at the session's isolation level, once. A statement that fails after it wrote, such as one through a `merge()` that [MariaDB 11.8 refuses](./engines/mariadb-queries.md#repeated-keys), changes no row on a table whose engine rolls back. On a MyISAM table the rows it wrote stay written.
- `insert` with a conflict mode updates the row its key names, or inserts it. On MySQL and MariaDB, it locks the row by its key first. On PostgreSQL, it is one `INSERT … ON CONFLICT` on the key columns. A clash on another unique index still fails, as `duplicate`.
- A constraint that the database enforces surfaces as an `ExternalWriteError`. Its `kind` is `invalid`, `missing`, `duplicate`, `reference`, `referenced`, `check` or `forbidden`, and it names the field or the constraint concerned. [Errors and refusals](./errors.md#external-write-errors) lists the server error behind each kind.

Nothing reports what triggers, cascades and other writers of the database change.

## What is refused

Each of these fails with a message that names what was refused:

- Writes to a relation without a key, and `atomicMutation`.
- `update` with an expression mapper, such as `update(row => …)`.
- `changes()`.
- A named instance, `createInstance` and `destroyInstance`. `listInstances` answers an empty list, and the default instance and `CROSS_INSTANCE` both read every row. With [`instanceDatabases`](./configuration.md#one-database-per-instance), a named instance is a database of the server, `listInstances` answers them, and `CROSS_INSTANCE` is refused.

A read does not refuse a field that the declaration does not name. The field is absent, as on any document that lacks it.

## The account to connect with

Give the module an account that can read, can write the rows it should, and can do nothing else. [The connection probe](./probe.md) checks one before you configure an instance with it. On MySQL and MariaDB:

```sql
CREATE USER 'dms_client'@'%' IDENTIFIED BY '…';
GRANT SELECT ON sales.* TO 'dms_client'@'%';
GRANT INSERT, UPDATE, DELETE ON sales.orders TO 'dms_client'@'%';
GRANT INSERT, UPDATE, DELETE ON sales.customers TO 'dms_client'@'%';
```

The pages on [PostgreSQL](./engines/postgresql.md#the-account-and-its-grants) and [SQL Server](./engines/sqlserver.md#the-account-and-its-grants) give the grants there. A write to a table that the account was not granted fails as `forbidden`. With such an account, a module wired by mistake to an owned instance on this URL fails at its first `CREATE` and does not change the client's database. Set `statementTimeoutMs` too, because these are someone else's production tables. On MySQL and MariaDB, it bounds reads only. On PostgreSQL it bounds every statement, and on SQL Server every statement but a cursor.

## The catalog

An external instance also implements `@antelopejs/interface-database-catalog`. The catalog describes and profiles the database for a generator: relations, columns, keys, references, row estimates, and aggregates over the data. It answers with this module's own registration rules. A relation that it calls mappable registers, and the declarations that it lists for a column are the ones that registration accepts.

- `Info` answers the engine, `mysql`, `mariadb`, `postgresql`, `sqlite` or `sqlserver`, and the URL's database. On MySQL and MariaDB, the role is the user part of `CURRENT_USER()`.
- On MySQL and MariaDB, a relation's kind is `table`, `partitioned` or `view`.
- On MySQL and MariaDB, a table's row estimate is `information_schema.TABLES.TABLE_ROWS`, an InnoDB estimate that the server caches. A view's estimate comes from its plan, which needs the `SHOW VIEW` privilege.
- On MySQL and MariaDB, an `AUTO_INCREMENT` column is reported as an identity generated `by default`.
- A relation with column-only grants is listed as unmappable, with the reason.

The catalog is a development tool. It answers under `ajs project dev` and `ajs project run`. It refuses under `ajs project start` unless you turn it on:

```typescript fragment
{
    mode: "external",
    url: "…",
    catalog: { enabled: true },
}
```

An owned instance refuses it.

### A connection that fails at startup

Wherever the catalog answers, an external instance whose first connection fails still starts. The catalog answers in development unless `catalog.enabled` says otherwise. The instance keeps the failure as the reason it has no connection, and every catalog and database call refuses with `<engine> adapter is not connected: <reason>`. The engine is the one `dialect` names. Under `auto`, no server has answered yet, so the engine is `PostgreSQL` for a PostgreSQL URL and `MySQL or MariaDB` for a MySQL or MariaDB one. The warning logged at startup names it the same way: `could not connect to <engine>; the instance starts without a connection and refuses every call until the project reloads`.

The module words the common reasons as a sentence and keeps the driver's code after it, as in `wrong user or password (28P01)`:

| Code on MySQL and MariaDB                | Code on PostgreSQL                       | Reason                                                                                                                                                                                                                                                |
| ---------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ER_ACCESS_DENIED_ERROR`                 | `28P01`                                  | wrong user or password                                                                                                                                                                                                                                |
| `ER_BAD_DB_ERROR`                        | `3D000`                                  | the database does not exist                                                                                                                                                                                                                           |
| `ER_DBACCESS_DENIED_ERROR`               |                                          | the user may not use the database, or it does not exist                                                                                                                                                                                               |
| `ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT` | `ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT` | the server is not answering at `host:port`                                                                                                                                                                                                            |
| `ER_SECURE_TRANSPORT_REQUIRED`           |                                          | the server requires SSL                                                                                                                                                                                                                               |
|                                          | `28000`, unencrypted                     | the server's message, then `the server may require SSL`                                                                                                                                                                                               |
| `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`       |                                          | the server encrypts the password with its RSA public key, which the driver does not fetch over a connection without TLS; set ssl, serverPublicKey with the server's public key in PEM, or allowPublicKeyRetrieval=true, in the url's query or in pool |

Any other failure keeps the driver's message. The instance connects again only when the project reloads, for example after its URL changes in `.env`.

Where the catalog does not answer, as under `ajs project start`, a failed connection fails construct. An owned instance always fails construct when it cannot connect.

Each consumer reaches the catalog through a connection on its own module entry. Two consumers of the same database give their connections the same id:

```typescript fragment
"dms": {
    importOverrides: [
        { interface: "@antelopejs/interface-database-catalog", source: "sql-erp", id: "erp" },
    ],
},
"dms-database": {
    importOverrides: [
        { interface: "@antelopejs/interface-database-catalog", source: "sql-erp", id: "erp" },
    ],
},
```

**Profiles never write and never wait long.**

- Every profile runs in one read-only transaction, whatever the connected account may write. Each measure has a 5 s statement timeout and a 1 s lock wait. On MySQL and MariaDB, the transaction is a `START TRANSACTION READ ONLY` on a connection that is closed afterwards.
- A measure that times out answers `{ status: "timeout" }`, and the rest of the profile stands.
- On MySQL and MariaDB, which have no block sampling, a table estimated above one million rows keeps the rows whose key's `CRC32` falls in one bucket of as many as it takes to read about 100,000, the same rows every time. A table without a key keeps a seeded random share. Either way the server still scans the table, within the measure's timeout. On every engine, a view above that size is read up to its first 100,000 rows.
- Calls run one at a time.

**Profiles answer aggregates, not rows.**

- Text columns answer no minimum or maximum.
- A profile names a value only as a category of an enum, or of a column with at most 25 distinct values, and only if the value is counted at least 5 times.
- The range of an enum or integer column ends at the smallest and largest values counted at least 5 times. On MySQL and MariaDB, they are counted as stored. When no value is, the range answers `{ status: "error", code: "empty" }`. Decimal, floating-point and date columns answer their true minimum and maximum.

**A sample of rows is for a person.** `SampleRows` is the one catalog function that answers row values. They are for a person to look at, never for a generator or a model.

- It answers at most 20 rows, every value as text cut at 200 characters, and a binary value as its length.
- It reads in the same read-only transaction and with the same timeouts as a profile, and samples a relation above one million rows the same way.
