---
title: Storage and schema
description: What a registered schema becomes in PostgreSQL, MySQL, MariaDB, SQLite and SQL Server, the field-type table, and how registration converges.
mode: reference
---

How a registered schema becomes tables, which field types map to which column types, and how registration reconciles the declared schema with the database. [PostgreSQL](./engines/postgresql.md#storage-layout), [SQLite](./engines/sqlite.md#storage-layout) and [SQL Server](./engines/sqlserver.md#storage-layout) list what only those engines do.

## Storage layout

A registered schema produces ordinary tables, in the database the URL names, that you can inspect and query directly. On MySQL, the table `items` of the schema `shop` is:

```sql
CREATE TABLE `shop__items` (
  `_id`       VARCHAR(512) NOT NULL,
  `_instance` VARCHAR(128) NOT NULL,
  `name`      LONGTEXT NULL,
  `price`     DOUBLE NULL,
  `paid`      TINYINT(1) NULL,
  `at`        DATETIME(6) NULL,
  `tags`      JSON NULL,                     -- declared "string[]"
  `title`     JSON NULL,                     -- declared "object"
  `_extra`    JSON NOT NULL DEFAULT (JSON_OBJECT()),
  `__k_name_3f1c9a02` VARCHAR(640) GENERATED ALWAYS AS (LEFT(`name`, 640)) VIRTUAL,
  PRIMARY KEY (`_instance`, `_id`),
  INDEX `name` (`_instance`, `__k_name_3f1c9a02`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_bin
  COMMENT='antelopejs:1:table:["shop","items"]';
```

MariaDB takes the same table with [a few other types](./engines/mariadb.md). PostgreSQL takes [`"shop"."items"`](./engines/postgresql.md#storage-layout), in a PostgreSQL schema named after the schema id. SQLite takes [`"shop__items"`](./engines/sqlite.md#storage-layout), and SQL Server [`[shop__items]`](./engines/sqlserver.md#storage-layout).

These rules hold on every engine:

- **When `_id` is absent, the module generates one** with `node:crypto.randomUUID` before the statement runs. So `insert` answers the keys without reading anything back. Callers may supply any string, such as `"user-123"`.
- **`_instance` is the instance discriminator.** It holds `''` for the unnamed instance, and it leads the primary key, so the primary key serves `WHERE _instance = ?` with no extra index. `CROSS_INSTANCE` is the absence of that condition. A document of a named instance carries that instance under `_instance` in every read. A document of the default instance carries no `_instance` key at all.
- **`_extra` holds undeclared fields.** You may write a field that your schema does not declare, and it round-trips. It has no column of its own, with the consequences listed under [Behaviour worth knowing](./behaviour.md).
- **`_id`, `_instance` and `_extra` are reserved.** Declaring `_instance` or `_extra` is an error at registration. Every engine but PostgreSQL compares these names without case. Declaring `_id` restates the key column, and the module accepts it as `string` and no other type. It adds no column, and the field is dropped from the shape.
- **A write payload may name `_id` and `_instance`, but not `_extra`.** A payload's `_id` is an assertion about which row is written, not an assignment. The module drops a payload's `_instance`, because no write moves a row between instances. Naming `_extra` is an error at query time.
- **`destroyInstance` deletes rows and never drops a table.** It deletes the instance's rows from every table of the schema, and the registry row, in one transaction. That transaction runs again when it meets a deadlock or a lock-wait timeout.

The engines differ here:

|                                 | PostgreSQL                                             | MySQL and MariaDB                                                              | SQLite                                                                       | SQL Server                                                             |
| ------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Table                           | `<tableId>` in the schema `<schemaPrefix><schemaId>`   | `<schemaPrefix><schemaId>__<tableId>`                                          | `<schemaPrefix><schemaId>__<tableId>`                                        | `<schemaPrefix><schemaId>__<tableId>`                                  |
| Longest name                    | 63 bytes                                               | 64 characters                                                                  | No limit                                                                     | 128 characters                                                         |
| Longest `_id` and instance id   | about 2,700 bytes together, what one index entry holds | 512 and 128 characters                                                         | No limit                                                                     | 322 and 128 characters                                                 |
| What marks a table              | an `_id` column                                        | the table comment, `antelopejs:1:table:` and the schema and table ids, as JSON | the schema and table ids, in `__antelope_marks`                              | the extended property `antelopejs`, with the text of the MySQL comment |
| Instance registry               | `__antelope.instances`                                 | `__antelope_instances`                                                         | `__antelope_instances`                                                       | `__antelope_instances`                                                 |
| [Change log](./change-feeds.md) | `__antelope.changes`, `__antelope.changes_reaped`      | `__antelope_changes`, `__antelope_change_clock`, `__antelope_change_reaped`    | `__antelope_changes`, `__antelope_change_reaped`, `__antelope_change_moving` | `__antelope_changes`, `__antelope_change_reaped`                       |

Registration refuses a table at the derived name that lacks the mark, so the module never converges a table it did not create.

### Two schemas that reach one table name

Everywhere but on PostgreSQL, the schema `shop` with the table `eu__items` and the schema `shop__eu` with the table `items` both give the name `shop__eu__items`. On SQLite, and on SQL Server unless the database compares names with case, `Shop` and `shop` give one name too. **The table belongs to the schema that registers it first.** The other is refused with `Table '…' holds the rows of '…'`, and so is every query on it, `destroyInstance` included. Rename one.

Earlier versions did not refuse the second schema on SQLite and SQL Server, so the two shared the table, and `destroyInstance` on one deleted the rows of the other. **A table made by such a version has no owner until a schema registers it again. The first to do so becomes its owner, with every row in it.** The module deletes and moves nothing, because no row says which schema wrote it. If two schemas share a table in your project:

1. Before you upgrade, choose the schema that keeps the table, and rename the other schema or its table in the code.
2. Upgrade and start the project. The renamed one gets an empty table of its own.
3. Copy the rows that belong to it with SQL, then delete them from the first table. Until you do, `destroyInstance` on the owner also deletes the rows of that instance that the other schema wrote.

To hand a table to another schema, for example after you renamed a schema from `Shop` to `shop`, take its owner away. The next schema that registers it becomes the owner. On SQLite:

```sql
DELETE FROM __antelope_marks WHERE table_name = 'shop__items' AND column_name = '';
```

On SQL Server, with the schema that holds the tables in the place of `dbo`:

```sql
EXEC sys.sp_dropextendedproperty @name = N'antelopejs', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'shop__items';
```

On MySQL and MariaDB:

- The module never creates a database per schema id, so its account needs rights on one database only.
- A name longer than 64 characters keeps its first 55, then `_` and 8 hex digits of the SHA-256 of the whole name. A character past U+FFFF, such as an emoji, becomes `_`, and adds the digits too. Registration refuses two tables, columns or indexes that reach one name, and compares names without case, as MySQL does.
- An `_id` longer than 512 characters fails with the server's own error, `Data too long for column '_id'`. `createInstance` and `destroyInstance` refuse an id longer than 128 characters. The two widths keep the primary key at 2560 bytes, within InnoDB's 3072-byte key limit at four bytes per character.

### One collation everywhere on MySQL and MariaDB

Every table, every text column, `_id`, `_instance` and every key column is `utf8mb4_0900_bin`, or `utf8mb4_nopad_bin` on MariaDB. Every connection sets the same collation for its literals and bound values. The choice follows from what the interface needs:

- **Binary.** Text compares and sorts by code point and is case-sensitive, so `eq("vase")` does not match `"Vase"`, and `"Vase"` sorts before `"bulb"`. JavaScript compares strings the same way.
- **NO PAD.** Trailing spaces are significant. `utf8mb4_bin` is a PAD SPACE collation, so `"a"` and `"a "` would be one primary key there.
- **One collation on both sides.** A literal in another collation than its column's stops the index from serving the comparison. The server default, `utf8mb4_0900_ai_ci`, never reaches a comparison.

On PostgreSQL, text follows the collation of the database, so choose it when you create the database. On SQLite, text compares by code point too, and trailing spaces are significant. On SQL Server, it compares by UTF-16 unit, and [a key ignores trailing spaces](./engines/sqlserver.md#indexes).

## Field types

The set of accepted tokens is closed and case-insensitive. `"date"` and `"Date"` both work.

| Declared                                 | PostgreSQL         | MySQL and MariaDB | SQLite         | SQL Server      | Notes                                                                                           |
| ---------------------------------------- | ------------------ | ----------------- | -------------- | --------------- | ----------------------------------------------------------------------------------------------- |
| `string`                                 | `text`             | `LONGTEXT`        | `text`         | `nvarchar(max)` | On MySQL and MariaDB, an index reaches it through a key column                                  |
| `number`                                 | `double precision` | `DOUBLE`          | `real`         | `float`         | JavaScript numbers are float64, so this type is exact                                           |
| `boolean`                                | `boolean`          | `TINYINT(1)`      | `boolean_int`  | `bit`           | Read back as a boolean                                                                          |
| `date`                                   | `timestamptz`      | `DATETIME(6)`     | `epoch_ms_int` | `datetime2(3)`  | In UTC, since every connection is. Read back as a `Date`                                        |
| `object` or `any`                        | `jsonb`            | `JSON`            | `json_text`    | `nvarchar(max)` | No declared shape                                                                               |
| nested record, such as `{ a: "number" }` | `jsonb`            | `JSON`            | `json_text`    | `nvarchar(max)` | The shape is kept for type inference and for the indexes over paths below it                    |
| `"string[]"` or `["string"]`             | `jsonb`            | `JSON`            | `json_text`    | `nvarchar(max)` |                                                                                                 |
| io-ts codec at the field root            | `jsonb`            | `JSON`            | `json_text`    | `nvarchar(max)` | The module records the codec and never calls it. The field is a plain JSON column with no shape |
| anything else                            | none               | none              | none           | none            | Error at registration, naming the field                                                         |

A field name longer than the engine allows gets a shortened column name, as table names do. A column name is therefore not always the field name verbatim.

**A number in a JSON column is the exact double you wrote**, in an array, in `_extra` or in a value the server computes. A negative zero stays negative on MySQL and MariaDB, and becomes `0` on the other engines. The JSON parser of `mysql:8.4` reads some doubles of 17 significant digits as a neighbour, and JSON text spells -0 as `0`. So on MySQL, the module binds every number as a `DOUBLE`, and assembles an array that a query computes, such as a `map` result, without printing its elements. A list or document whose only numbers are integers up to 2^53 is still bound as one JSON text, so a long list of keys stays one argument. MariaDB [keeps the text it is given](./engines/mariadb.md#session-and-storage), so the module does this only for a negative zero there.

## Indexes

Declared indexes, the key columns that let JSON paths and text reach an index on MySQL and MariaDB, and which queries an index serves are on their own page: [Indexes](./indexes.md). PostgreSQL's are under [Indexes on PostgreSQL](./engines/postgresql.md#indexes).

## Schema convergence

Registration reconciles the declared schema with what the database holds.

If it cannot reach the database, the next query runs it again, and the queries made meanwhile wait for that one attempt. A registration that is refused stays refused until the module connects again or the schema is registered again, and every query on the schema answers its message.

| Change                                           | `safe` (default)                                                    | `destructive`                            |
| ------------------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------- |
| New table                                        | Created                                                             | Same                                     |
| New declared field                               | Column added, then its values moved out of `_extra`                 | Same                                     |
| Declared type differs from the column            | Error naming the column                                             | Column type changed                      |
| Column exists, no longer declared                | Warning, column kept and [marked](#a-field-that-comes-back)         | Column dropped, with the indexes over it |
| Field declared again over a column that was kept | Values written meanwhile moved out of `_extra`, over the older ones | Same                                     |
| Index missing                                    | Built                                                               | Same                                     |
| Index definition changed                         | Rebuilt                                                             | Same                                     |
| Module-signed index no longer declared           | Dropped                                                             | Same                                     |
| Index the module did not create                  | Left alone, unless it holds a name the module derives               | Same                                     |
| Key column missing, or no longer needed          | Added or dropped (MySQL, MariaDB and SQL Server)                    | Same                                     |
| Watched table's columns changed                  | New triggers, then the old ones dropped (not on PostgreSQL)         | Same                                     |

A type mismatch is fatal under `safe` because it would otherwise be a failure at query time, silent until the first read. Dropping an index loses no data, which is why the index rows need no opt-in. Under `destructive`, the server converts the stored values itself. A value it cannot convert fails the change, which then changes nothing.

### A field that comes back

Under `safe`, a column stays when its field is no longer declared. From then on the field is an undeclared one: a write puts it in `_extra`, and the column keeps the older value. **When you declare the field again, a row reads the value that was written last.** Registration moves each value of `_extra` into the column, over what the column holds. A row that nothing wrote meanwhile reads its older value.

- **Registration marks the column when the field goes**, and moves the values only for a marked column. Earlier versions, `@antelopejs/mysql` and `@antelopejs/postgres` included, gave it no mark. If you upgrade while the field is undeclared, start the project once before you declare it again. If the field was declared again under such a version, the column keeps the value it has, and the other one stays in `_extra`. The module cannot tell which is newer.
- **A null written last reads as null**, and so does a value of another type, such as a number written to a field that is declared a `string` again. That value stays in `_extra`. There is one exception. If the table already held such a null or such a value under a value of the column when the field went, the column keeps its value on every row whose value in `_extra` it cannot hold. So does the column of a field whose name passes the engine's limit, or comes within three characters of it.
- **A value left in `_extra` because its column could not take it can read again** after an `update` of the field: once the field is undeclared again, and on PostgreSQL also when that update wrote null. A `replace` removes it.
- **Removing the field is no value.** If you set it to `undefined`, or replace the document without it, while it is undeclared, the older value reads again.
- **Do not write one field from two definitions at once.** When a process that declares the field and one that does not both write it on the same row, the next registration that declares it takes the value in `_extra`.
- **If you go back to an earlier version, take the marks away before you upgrade again.** An earlier version leaves them, so a field that it declared and wrote again would lose those writes to the older values of `_extra`. See [the statements](#take-the-marks-away).

The mark is `antelopejs:1:pending` or `antelopejs:1:pending:held`. It is the comment of the column on MySQL, MariaDB and PostgreSQL, its extended property on SQL Server, and a row of `__antelope_marks` on SQLite. A column with a comment of your own gets no mark. On MySQL and MariaDB, neither does one that you gave a default or made `NOT NULL`.

#### Take the marks away

Run the statement of your engine for each marked column, here `city` of the table `shop__items`:

```sql
-- PostgreSQL
COMMENT ON COLUMN "shop"."items"."city" IS NULL;
-- MySQL and MariaDB, with the type the column has
ALTER TABLE `shop__items` MODIFY COLUMN `city` LONGTEXT NULL;
-- SQLite
DELETE FROM __antelope_marks WHERE table_name = 'shop__items' AND column_name = 'city';
-- SQL Server, with the schema that holds the tables in the place of dbo
EXEC sys.sp_dropextendedproperty @name = N'antelopejs', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'shop__items', @level2type = N'COLUMN', @level2name = N'city';
```

### How convergence runs

**Tables and columns converge before the schema is ready. Indexes converge after it, in the background.** A schema answers queries once its tables, columns, backfills and triggers have converged. No read ever waits for a secondary index, and results never depend on whether one exists yet. Writes to a schema that declares a unique index wait for the first pass of the index phase, unless the database already holds the index.

**A refused index is skipped, and the next registration tries again.** If you add `unique` to an index over rows that already share a key, the build fails with a duplicate. The module logs the failure, keeps the other indexes building, and the previous index, if any, keeps serving. On MySQL, MariaDB and SQL Server, the writes that the unique index would check are then refused until a registration builds it. On PostgreSQL and SQLite they go through. Remove the duplicates, then restart. See [A unique index the server refuses](./indexes.md#a-unique-index-the-server-refuses).

**Several processes may converge the same schema at once.** A lock per schema serializes the tables phase. The process that goes second waits for the first, reads the catalog again, and finds nothing left to do. The index phase takes a second lock. A process that finds it held waits for the holder to finish, then reads the catalog and builds what the holder's plan left out, such as an index only its own schema declares. It then keeps an index that its own schema does not declare, because the holder may run a newer definition.

The rest of this section is about MySQL and MariaDB. [PostgreSQL](./engines/postgresql.md#schema-convergence), [SQLite](./engines/sqlite.md#schema-convergence) and [SQL Server](./engines/sqlserver.md#schema-convergence) say how those engines do the same work in one transaction.

**The module moves a new column's values out of `_extra` in chunks.** The new column is added with the comment `antelopejs:1:pending`. The module then moves the existing values from `_extra` into it, 1000 rows per statement in key order, and clears the comment. Until it is cleared, the next registration moves values again, so a stop part way finishes on the next start. A value that the column cannot hold, such as a string under a declared `number`, a date string that names no real day, or a JSON `null`, stays in `_extra` and is not coerced. A read through the module does not answer it, because the declared column wins over an `_extra` key of the same name and the column is NULL. SQL still reads it in `_extra`.

**MySQL has no transactional DDL, so each statement commits on its own.** The module reads the catalog, plans the next step from what it finds, runs it, and reads the catalog again. Progress lives in the catalog only: the table comment, the pending column comment and the index comments. A process that stops after any statement leaves a table that the next registration finishes from where it is. A step whose object another process already created or dropped counts as done.

**Indexes build online, except a `multi` one.** The module builds a btree index with `ALGORITHM=INPLACE, LOCK=NONE`, so the table keeps taking reads and writes while the index builds. MySQL cannot build a multi-valued index that way, so a `multi` index builds with `LOCK=SHARED`, which blocks writes to the table until it is built. An index carries its signature as its comment in the statement that builds it, so there is no unsigned window, and a failed build leaves no index behind.

**The module owns the indexes it signed.** It recognizes them by a comment that starts with `antelopejs:`. An unsigned index at a declared index's name is replaced, and an unsigned index at any other name is left alone. Give a hand-made index a name no declaration uses.

**The convergence locks are named locks (`GET_LOCK`) per schema and database.** While a phase waits for either lock, it asks for it again every second on a pooled connection that it gives back at once, so convergence in another process never holds this process's connections, however many schemas wait for it. Each phase that holds its lock runs on a connection of its own, which releases the lock if the process dies.

**DDL waits at most 5 s for a metadata lock**, because every later statement on the table queues behind an `ALTER` that waits. A step that times out on a lock is retried with a growing pause, up to 6 attempts. A tables-phase step that still times out fails registration and names the step. An index step that still times out is skipped until the next registration, unless it builds a unique index. The writes that index would check are then refused, and later passes of the phase try it again until the transaction that holds the table ends. See [A unique index a lock holds off](./indexes.md#a-unique-index-a-lock-holds-off). Unregistering the schema stops those passes. Shutting the module down stops a running index build with `KILL QUERY`, and the next registration builds it again.
