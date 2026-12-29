---
title: SQLite
description: Reference for running on SQLite, from the URL and the files it writes to indexes, sorting, writers in several processes, change feeds, external files and limits.
mode: reference
---

This page lists what the module does on SQLite that it does differently on the other engines. SQLite needs no server and no account. The module opens it through [`node:sqlite`](https://nodejs.org/docs/latest-v24.x/api/sqlite.html), which Node.js carries, so it adds no package to a project.

## The URL and the options

```typescript fragment
{
    url: "sqlite:./data/app.db",
    pool: { lockTimeoutMs: 10_000 },
}
```

| URL                               | Database                                                           |
| --------------------------------- | ------------------------------------------------------------------ |
| `sqlite:./data/app.db`            | A file, from the working directory of the process                  |
| `sqlite:/var/lib/app/app.db`      | A file by its absolute path. `sqlite:///var/lib/app/app.db` is too |
| `sqlite::memory:`                 | The memory of this process, until it ends. A reconnect keeps it    |
| `file:` in the place of `sqlite:` | The same                                                           |

An owned instance creates the file and its folder when they do not exist. With `dialect: "sqlite"` and no `url`, the file is `antelopejs.db` in the working directory.

`pool` takes two options:

| Option            | Default | What it sets                                                                                   |
| ----------------- | ------- | ---------------------------------------------------------------------------------------------- |
| `lockTimeoutMs`   | `10000` | How long a write waits for another process that is writing, before it fails                    |
| `connectionLimit` | `10`    | How many cursors and transactions may hold a connection of their own at once. The others queue |

`construct` refuses these settings:

| Setting                                                                    | Message                                                                                                                    |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A `pool` option of another engine                                          | `pool.{option} cannot be set on SQLite, which takes lockTimeoutMs and connectionLimit`                                     |
| A `lockTimeoutMs` or `connectionLimit` that is not a positive safe integer | `pool.{option} must be a positive safe integer, received {value}`                                                          |
| A `statementTimeoutMs` above 0                                             | `statementTimeoutMs cannot be set on SQLite: it runs in this process, each statement to its end`                           |
| A `url` with no path                                                       | `The URL '{url}' names no file: write sqlite:<path>, or sqlite::memory: for a database that ends with the process`         |
| `mode: "external"` on a database in memory                                 | `mode "external" reads a database that already exists, and one in memory is empty when it opens: name its file in the url` |

An external instance whose catalog answers starts all the same after the last of these, and [refuses every call](../external-mode.md#a-connection-that-fails-at-startup) with that message.

The other options keep the meaning and the defaults that [Configuration](../configuration.md) gives. `changePollIntervalMs` is 100 ms, and `cursorBatchSize` is 1,000 rows.

## Files

The module keeps an owned file in [WAL mode](https://sqlite.org/wal.html), with `synchronous = NORMAL`. Readers never wait for a writer, and a writer never waits for readers. Two more files stand beside the database while it is open, `app.db-wal` and `app.db-shm`. They belong to it, so copy or move the three together, or make a copy that is one file with `VACUUM INTO 'copy.db'`.

A crash of the process loses no committed write. A loss of power can undo the last commits, and never damages the file.

WAL needs memory that every process on the file shares. Put the file on a disk of the machine, and never on a network file system.

## Storage layout

```sql
CREATE TABLE "shop__items" (
  "_id" text NOT NULL,
  "_instance" text NOT NULL DEFAULT '',
  "name" text,
  "price" real,
  "paid" boolean_int,                     -- 0 or 1
  "at" epoch_ms_int,                      -- milliseconds since 1970
  "tags" json_text,                       -- declared "string[]"
  "title" json_text,                      -- declared "object"
  "_extra" json_text NOT NULL DEFAULT '{}',
  PRIMARY KEY ("_instance", "_id")
);
CREATE INDEX "shop__items__name" ON "shop__items" ("_instance", "name", "_id");
```

- **A table is named `<schemaPrefix><schemaId>__<tableId>`**, and an index `<table>__<index>`. SQLite sets no limit on the length of a name, an `_id` or an instance id.
- **SQLite reads names without case.** Registration refuses two tables, or two fields of one table, whose names differ only by the case of ASCII letters.
- **The type of a column names what it holds.** SQLite stores a date as an integer and a boolean as 0 or 1. JSON is minified text.
- **The module's own tables start with `__antelope_`.** `__antelope_instances` is the instance registry, `__antelope_marks` holds [the owner of each table](../storage.md#two-schemas-that-reach-one-table-name) and [the columns whose field went](../storage.md#a-field-that-comes-back), and the ones that start with `__antelope_change` belong to change feeds.

A program that is not AntelopeJS can read and write the tables. No index and no trigger of the module calls a function that only the module defines.

## Indexes

An index keys on the column, or on the expression that a read of the field compiles to. There are no generated columns. An index on a `date` member below a declared field keys on the stored JSON, so it enforces `unique` and serves no read.

- An index leads with `_instance`. `crossInstance: true` adds an unprefixed twin, `<table>__<index>__g`. One that is not unique ends with `_id`, which puts the tied rows of a page in order.
- `unique: true` makes the first one `UNIQUE`. Rows that lack a field of the key never conflict. A JSON null under an undeclared field is a value, so the index refuses a second one in the same instance.
- An index over a field of no declared type tells numbers, texts, booleans and nulls apart. It keys every list alike, and every object, so a `getAll` by a list tests each list of the instance. A `unique` index compares two lists, or two objects, by their stored text. Two objects that hold the same keys in another order do not conflict.
- `getAll`, `between` and `orderBy` reach an index over such a field. A `filter` that compares the field with a string does not, unless the schema declares the field.
- **The choice of an index does not depend on the rows.** The module writes [fixed statistics](https://sqlite.org/lang_analyze.html#fixed_results_of_analyze) into `sqlite_stat1` for each table and index it makes. Do not run `ANALYZE` or `PRAGMA optimize` on an owned file. They replace the statistics by averages, and SQLite can then read a whole table for one small instance.
- **There is no `multi` index over a list or an object.** Registration logs a warning and leaves it out. An `includes` or a `getAll` on a list then reads every row of the instance.

SQLite joins by nested loops alone. Where no index serves a `joinInner` or a `lookup`, it builds an index for the statement, over the rows it would otherwise read again for each row on the left.

## Schema convergence

The [table of changes](../storage.md#schema-convergence) holds. Tables, columns and backfills converge in one transaction, so a stop part way leaves nothing behind. SQLite builds an index in one statement, and every other writer of the file waits for it.

SQLite changes the type of no column. Under `destructive`, the module renames the column, adds one of the new type, copies the values and drops the old one, in the same transaction. A value that the new type cannot hold fails the registration, and the table stays as it was.

## What queries answer

| Behaviour                                                                              | On SQLite                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A declared field with no value                                                         | The key is absent, as on MySQL and MariaDB                                                                                                                                                                                       |
| NULL in an ascending sort                                                              | First                                                                                                                                                                                                                            |
| Text comparison                                                                        | By code point, case-sensitive                                                                                                                                                                                                    |
| Values of mixed kinds in one sort                                                      | Absent, null, numbers, strings, `false`, `true`, arrays, objects                                                                                                                                                                 |
| `-0` inside a list or an object, or in an undeclared key                               | Reads back as `0`                                                                                                                                                                                                                |
| A key that another program stored twice in one object                                  | A read of the key answers the first member. The whole object keeps the last                                                                                                                                                      |
| `Infinity` in a `number` column                                                        | Kept. A document built from the row leaves the key out                                                                                                                                                                           |
| `match`                                                                                | JavaScript's own regular expressions, with no translation. A pattern may open with flags, such as `(?i)` to ignore case. A pattern computed from a value reads the same way. A declared number, boolean or date matches its text |
| `upcase` and `downcase`                                                                | JavaScript's, for every script                                                                                                                                                                                                   |
| A date before the year 0 that version 0.3.0 or older stored inside a list or an object | Keeps a text that is no date, such as `-043-03-15T12:30:00.000Z`, until you write it again. A new one is stored as `-000043-03-15T12:30:00.000Z`                                                                                 |
| A date part in a named time zone                                                       | Read from the time zone data of Node.js. An unknown zone fails the query                                                                                                                                                         |
| `includes` on a value that is not a list                                               | Finds nothing                                                                                                                                                                                                                    |
| `without` over an array                                                                | `null`                                                                                                                                                                                                                           |

**A statement whose patterns take too long fails**, with `matching the pattern … took longer than 1000 ms in one statement`. SQLite holds the process while it runs, so the module gives one statement, or one batch of a cursor, a second of matching beyond the time it takes to read each text once. Only a pattern that tries a text in many ways spends it. A pattern that repeats a group, such as `^\w+(\.\w+)*$`, runs under a timer, which adds about 0.15 ms per row.

## Writes

SQLite lets one connection write at a time, in the whole file. The module takes that turn when a write starts:

- **Writers of one process queue in the order they came.** Each write is one statement, or one transaction that begins with `BEGIN IMMEDIATE`, so no write computes from a row that another one is changing. A filter is tested on the rows as they stand.
- **Writers of several processes try again.** SQLite has no queue between processes, so a write that finds another process writing asks again after a random pause of at most 50 ms, up to `lockTimeoutMs`. Past that it fails with `database is locked`. An `update`, a `replace`, a `delete` or an `insert` with a conflict mode runs [three times in all](../behaviour.md#writing) before it fails. The event loop runs during the pauses.
- **There are no deadlocks.**

One statement binds at most 32,766 values. Split a larger `insert` in the caller.

## Change feeds

The first feed on a table creates three row triggers on it. Each one adds a row to `__antelope_changes`, in the transaction of the write, with an image of the row before and after it. [What every engine guarantees](../change-feeds.md#what-every-engine-guarantees) holds, and SQLite gives one guarantee more: **events arrive in commit order, across rows and tables.** One transaction writes at a time, so the number an event takes follows the order of the commits.

- A write of this process wakes its feeds at once.
- For a write of another process, the module reads [`PRAGMA data_version`](https://sqlite.org/pragma.html#pragma_data_version) twice every `changePollIntervalMs` while a feed is open. This counter changes when another connection commits, and reading it reads no table.
- After a commit, the module looks at the log once, and wakes only the feeds of the tables that have new rows. A feed that nothing wakes reads the log every 5 seconds.
- The log is a table of the file. A restart of the process keeps it, and [retention](../change-feeds.md#retention) empties it.
- Any program that writes the file fires the triggers, so its changes reach the feeds too.
- A log that is emptied or created again by hand ends every open feed with a loss.

A database in memory has one connection, so only its own process writes it.

## External mode

`mode: "external"` opens a file that already exists. It refuses a path with nothing at it, and a database in memory.

```typescript fragment
{
    mode: "external",
    url: "sqlite:/srv/erp/sales.db",
}
```

The schema id is the name of the file without its extension, here `sales`. A file called `temp.db` is refused, because SQLite keeps that name for itself. The table id is a table or a view. The module leaves the journal mode of the file as it is. A file that is not in WAL mode makes readers and writers wait for each other.

SQLite takes any word as the type of a column, and stores a value of another type beside it. The module reads the declared type by the words in it, the first match in this table:

| Type of the column contains                     | Declare it as                                                                                                                                            |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BOOL`                                          | `boolean`                                                                                                                                                |
| `JSON`                                          | `object`, `any` or a list                                                                                                                                |
| `DATETIME`, `TIMESTAMP`, or `DATE` at its start | `date`                                                                                                                                                   |
| `UUID`, `GUID`, or `TIME` at its start          | `string`                                                                                                                                                 |
| `INT`                                           | `number`, `string` or `boolean`                                                                                                                          |
| `CHAR`, `CLOB`, `TEXT`                          | `string`                                                                                                                                                 |
| `REAL`, `FLOA`, `DOUB`                          | `number`                                                                                                                                                 |
| `DEC`, `NUM`                                    | `number` or `string`                                                                                                                                     |
| nothing                                         | Any type. A `number` or a `date` reads a value of another type as none, a `string` reads it as its text, and a `boolean` reads any value but 0 as `true` |

- **SQLite has no type for a date.** The module reads text as ISO 8601 in UTC, and a number as seconds since 1970, or as milliseconds when it is an integer of 100,000,000,000 or more. It writes `2026-01-31 10:00:00.000`, and `2026-01-31` for a `DATE`. Registration warns that the pairing loses information. A comparison or a sort by a date reads every row of the table, because the module cannot tell in which form an index holds the dates.
- **An integer has up to 64 bits**, whatever its type is called. Declared a `number`, one beyond 2^53 is rounded. Registration warns about it only for a type that contains `BIGINT`, `BIG INT`, `INT8` or `INT64`. Declare the column a `string` to read every digit.
- **An `INTEGER PRIMARY KEY` is the number of the row.** SQLite fills it where an `insert` leaves it out, and the module answers the key.
- **There are no accounts.** The rights are those of the process on the file. A view is read-only.
- SQLite does not say which side of a foreign key refused a row. The module reports `referenced` for a delete and `reference` for any other write.

## The connection probe

[The probe](../probe.md) opens the file to read it, and never creates one. It answers `signed-in` with `canWrite` as the file's permissions say, or `refused` with the refusal `database` for a path with nothing at it and for a file that is not a database.

## Limits

- **SQLite runs inside the process.** A statement holds the event loop from its start to its end, so a report that reads a million rows delays every request meanwhile. Use a server for such work.
- **No statement can be stopped**, by a timeout or otherwise.
- **One write at a time in the whole file**, also across tables and instances.
- **One machine.** Processes on two machines cannot share a file.
- There is no `multi` index over a list or an object, as [Indexes](#indexes) explains.
