---
title: Move from the PostgreSQL or the MySQL package
description: How to replace the separate PostgreSQL or MySQL package with the SQL package, what to change in the configuration, and every behaviour that differs afterwards.
mode: how-to
---

`@antelopejs/sql` replaces `@antelopejs/postgres`, which serves PostgreSQL, and `@antelopejs/mysql`, which serves MySQL and MariaDB. It is one module for these three engines, SQLite and SQL Server. This page compares it with the last release of each, `@antelopejs/postgres` 0.4.13 and `@antelopejs/mysql` 0.2.14.

**No data migration is needed.** Each engine keeps the tables, columns, indexes, triggers and change log of its old package. A test opens a database that each old package wrote, and checks that no table, index, trigger or row changes, but for one index on MySQL. **A `multi` index over a `string[]` field is built again at the first start**, because the old one made queries leave out the rows whose list is empty. The build blocks writes to its table. An old process that starts later puts the old index back until a new one starts. A column whose field the schema no longer declares also gets [a mark](./storage.md#a-field-that-comes-back) at the first start. The locks have the same names too, so you can replace the processes of a deployment one after the other. An old process keeps the behaviour of its own package until you replace it. Old and new processes can also start together. On PostgreSQL, a process on `@antelopejs/postgres` before 0.4.13 is the exception: it does not take the lock that guards the module's own functions, so its start or the new one can fail with `tuple concurrently updated`. Start that process again.

<!-- antelopejs-docs-node:start -->

This package requires Node.js `>=24`.
<!-- antelopejs-docs-node:end -->

Both old packages also ran on the major before it. **If you run an older Node.js, upgrade it before you change the package.**

## From `@antelopejs/postgres`

1. In `antelope.config.ts`, change the package name:

   ```typescript fragment
   modules: {
     postgres: {
       source: {
         type: "package",
         package: "@antelopejs/sql",
         version: "latest",
       },
       config: { url: "postgres://app@localhost:5432/my_project" },
     },
   },
   ```

2. Decide on the module key, `postgres` above. It is a name of your choice, so you can keep it. If you rename it, for example to `sql`, rename it in the paths of `envOverrides` as well, such as `modules.sql.config.url`.
3. Check that `config.url` is set. The default URL is now the MySQL one. If you relied on `postgres://postgres@localhost:5432/antelopejs`, write it out or set `dialect: "postgres"`.
4. If the scheme of the URL is not `postgres://`, `postgresql://` or `socket://`, set `dialect: "postgres"`.
5. Leave the other keys as they are. Each keeps its name, its meaning and its default. If you set `pool.types`, remove it.
6. In code that uses the connection probe, import it from `@antelopejs/sql/dist/probe`.
7. In log filters, change the channel `postgres` to `sql`.
8. Remove `@antelopejs/postgres` from the project, then start it.

The account needs the same rights as before.

### What differs from `@antelopejs/postgres`

| Behaviour                                                                                                                                                                                                                                                                                                       | What to do                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| On tables the module owns, `update`, `replace` and `delete` run again after a deadlock or a lock-wait timeout. The old package failed with `deadlock detected` or `canceling statement due to lock timeout`                                                                                                     | Remove a retry of your own if you like. An atomic mutation and an `insert` without a conflict mode still run once                                                                                                    |
| Writers of several rows [take turns](./engines/postgresql.md#writes-that-contend) when they wait more than 250 ms for each other's rows. The server logs `canceling statement due to lock timeout` for each write that gave up                                                                                  | Leave that line out of your alerts. The write ran again                                                                                                                                                              |
| An `insert` with a conflict mode runs again too, and a batch writes its documents in the order of their `_id`. Two batches that named the same rows in opposite orders mostly failed with `deadlock detected` before                                                                                            | Nothing for the answer, which still lists the ids in the order given. A change feed delivers the events of such a batch [in the order of `_id`](./engines/postgresql-change-feeds.md#ordering), not of the documents |
| An `insert` with `conflict: "update"` writes null for a field set to `undefined`, a nested one included. The old package kept the stored value, and left a nested field out                                                                                                                                     | Leave a field out of the document to keep its value                                                                                                                                                                  |
| A batch with a conflict mode that names one `_id` twice throws `DuplicateKeyError`, before any statement runs. The old package answered the server's own error                                                                                                                                                  | Test for the error with `IsDuplicateKeyError`                                                                                                                                                                        |
| An open change feed ends with an error when PostgreSQL recovers from a crash, a killed backend included, because the crash empties the change log. The old package's feed went on delivering                                                                                                                    | Open the feed again when it ends with an error, as after a server restart                                                                                                                                            |
| `orderBy` before a `slice` or an `nth` puts rows that share the sorted value in `_id` order, or in the order of the key on an external table, and a descending sort reverses it. This holds in a nested query too. Such rows came in no defined order, so pages repeated some rows and skipped others           | Nothing                                                                                                                                                                                                              |
| Some pages of a sorted list are slower, because of that order. On 100,000 rows with 30 a page, a first page went from about 1 ms to about 2 ms. A page at offset 90,000 took 12 to 18 ms and now takes 44 to 55 ms on an index with three values. With no index, it took 40 to 90 ms and now takes about 160 ms | Measure the deep pages that must be fast                                                                                                                                                                             |
| Inside a `group`, a chain that starts with `distinct` answers as it does outside one. `distinct(…).count()` counts the missing value, and `distinct(…).map(f)` removes repeats before `f` runs, so `count`, `sum` and `avg` can change                                                                          | Check totals that a `group` computes after `distinct`                                                                                                                                                                |
| A `lookup` on a list finds its rows through an index also when the other key is a number, a boolean or a date                                                                                                                                                                                                   | Sort the looked-up elements yourself if you need an order. It was never guaranteed, and it can change                                                                                                                |
| Bitwise operators read every digit of a number above 15 digits. They rounded it first before                                                                                                                                                                                                                    | Nothing                                                                                                                                                                                                              |
| An index that the server refuses to build no longer stops the index phase: the other indexes are built                                                                                                                                                                                                          | Nothing                                                                                                                                                                                                              |
| A change to a table that gives up on your `lock_timeout` while the tables are prepared is tried again. The old package refused the schema                                                                                                                                                                       | Nothing                                                                                                                                                                                                              |
| A schema defined while the database cannot be reached is registered again by the next query. The old package refused every query on it until a restart                                                                                                                                                          | Nothing                                                                                                                                                                                                              |
| A `statementTimeoutMs` that is not a whole number from 0 to 31,536,000,000 is refused                                                                                                                                                                                                                           | Correct the value                                                                                                                                                                                                    |
| A literal `match` pattern reads `\d`, `\w`, `\s` and `\b` as JavaScript does, so `^\w$` no longer matches `é`, and a hyphen beside one of them in a class is a hyphen, as in `[\w-.]`, which failed the query                                                                                                   | Check patterns that relied on `\w` for accented letters                                                                                                                                                              |
| `match` on a declared text field that holds no value answers `false`, as on MySQL and MariaDB. It answered `null`, so `match(…).eq(false)` left such a row out                                                                                                                                                  | Nothing, unless a query compares the answer of `match` with `null` or `false`                                                                                                                                        |
| `slice(NaN, …)` starts at the first row, as in JavaScript. It answered no row                                                                                                                                                                                                                                   | Nothing                                                                                                                                                                                                              |
| `get(…)` or `nth(…)` followed by a `default`, or by `key(name, default)`, answers the default where the row is not there. It answered `undefined` or `null`                                                                                                                                                     | Drop the default where a missing row must be told apart                                                                                                                                                              |
| Error messages name `@antelopejs/sql` and say "account"                                                                                                                                                                                                                                                         | Update code that matches a message by its text                                                                                                                                                                       |

### Coming from a version before 0.4.13

These changed in `@antelopejs/postgres` 0.4.13, so they are new to you if you run an older one:

- `update(fn)` whose function answers a document that is not known until the statement runs, such as `row.key("patch")`, keeps the declared fields that the document does not name. It cleared them before. To clear a field, name it with `undefined` or `null`, or use `replace`.
- A `filter` works on the rows of a `group`.
- A column can be added to a table while an index is being built on it. The two could deadlock.

Version 0.4.12 changed these too:

- A change feed delivers [what was committed since its previous read](./engines/postgresql-change-feeds.md#ordering), in the order it was written. A transaction that writes first and commits last arrives later than one that committed before it. Until then, an open transaction held back every event written after its own, so a feed kept insert order across unrelated rows, and it could skip events when transactions overlapped. If a consumer relies on the order across rows, make it rely on the order within one row.
- A `lookup` on a list finds its rows through an index when the other key is a text column, so the order of the looked-up elements can change.

## From `@antelopejs/mysql`

1. In `antelope.config.ts`, change the package name:

   ```typescript fragment
   modules: {
     mysql: {
       source: {
         type: "package",
         package: "@antelopejs/sql",
         version: "latest",
       },
       config: { url: "mysql://app@localhost:3306/my_project" },
     },
   },
   ```

2. Keep the module key `mysql`, or rename it together with the paths of `envOverrides`, such as `modules.sql.config.url`.
3. Check the scheme of `config.url`. If it is neither `mysql://` nor `mariadb://`, set `dialect` to `"mysql"` or `"mariadb"`. A URL whose scheme names no engine is refused without it.
4. Leave the other keys as they are. Each keeps its name, its meaning and its default.
5. In code that uses the connection probe, import it from `@antelopejs/sql/dist/probe`.
6. In log filters, change the channel `mysql` to `sql`.
7. Remove `@antelopejs/mysql` from the project, then start it.

The account needs the same rights as before, on MySQL and on MariaDB.

### What differs from `@antelopejs/mysql`

| Behaviour                                                                                                                                                                                                                                                                                                                                                        | What to do                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `update(fn)` whose function answers a document that is not known until the statement runs, such as `row.key("patch")`, keeps the declared fields that the document does not name. It cleared them before                                                                                                                                                         | To clear a field, name it with `undefined` or `null`, or use `replace` |
| `update(fn)` whose function merges a field set to `undefined`, such as `row.merge({ name: undefined })`, clears that field. The old package kept the stored value                                                                                                                                                                                                | Leave the field out of the `merge` to keep its value                   |
| An `insert` with `conflict: "update"` writes null for a field set to `undefined`, a nested one included. The old package kept the stored value, and left a nested field out                                                                                                                                                                                      | Leave a field out of the document to keep its value                    |
| `orderBy` before a `slice` or an `nth` puts rows that share the sorted value in `_id` order, or in the order of the key on an external table, and a descending sort reverses it. This holds in a nested query too. Pages repeated some rows and skipped others on a sort that no index serves, and on MariaDB also on some descending sorts that an index serves | Nothing                                                                |
| On MySQL, a first page sorted on one index and filtered on another is slower, because of that order. On 100,000 rows with 30 a page, it went from about 1.5 ms to 3 ms                                                                                                                                                                                           | Measure the pages that must be fast                                    |
| A `filter` works on the rows of a `group`                                                                                                                                                                                                                                                                                                                        | Nothing. The old package refused it                                    |
| Inside a `group`, a chain that starts with `distinct` answers as it does outside one. `distinct(…).count()` counts the missing value, and `distinct(…).map(f)` removes repeats before `f` runs, so `count`, `sum` and `avg` can change                                                                                                                           | Check totals that a `group` computes after `distinct`                  |
| A process that waited for another one to build the indexes of a schema drops no index. It dropped the ones its own schema did not declare, so an old version of a project could remove an index that a newer one had just built                                                                                                                                  | Nothing. An index that nothing declares goes at a later start          |
| On MariaDB, a `map` that holds a `lookup` over sliced or grouped rows answers. It could fail with `Unknown column`                                                                                                                                                                                                                                               | Nothing                                                                |
| A schema defined while the database cannot be reached is registered again by the next query. The old package refused every query on it until a restart                                                                                                                                                                                                           | Nothing                                                                |
| Error messages name `@antelopejs/sql`, and the engine where the module knows it: `PostgreSQL`, `MySQL` or `MariaDB`                                                                                                                                                                                                                                              | Update code that matches a message by its text                         |
| `get(…)` or `nth(…)` followed by a `default`, or by `key(name, default)`, answers the default where the row is not there. It answered `undefined` or `null`                                                                                                                                                                                                      | Drop the default where a missing row must be told apart                |

A `lookup` on a list finds its rows through an index since 0.2.14. If you come from an older version, the order of the looked-up elements can change.

## What differs in external mode

These apply to a database the module does not own, whichever package you come from.

| Behaviour                                                                                                                                                                                                                                                                                                                                   | What to do                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| When an index starts with the other key, a `lookup` by a list, or after a `without`, reads it and [compares in the column's type](./external-mode.md#values). A value that a read rounds no longer finds its row: a `BIGINT` beyond 2^53 or a long `DECIMAL` declared `number`, and on MySQL and MariaDB a `TIMESTAMP(6)` with microseconds | Declare a 64-bit integer column `string`. Do not look a row up by a value that a read rounded |
| On PostgreSQL, a `lookup` by a list no longer finds a `NaN` in a `numeric` or `real` column                                                                                                                                                                                                                                                 | Nothing, unless you use `NaN` as a key                                                        |
| On PostgreSQL, `filter` and a `lookup` by one key find a `numeric` value such as `0.3333333333333333` that they missed                                                                                                                                                                                                                      | Nothing                                                                                       |

## Check the result

Start the project and read its log on the channel `sql`. A registration that found the database as the old package left it logs no `converged the tables of schema` line and no `converged the indexes of schema` line, unless your declarations changed. If you see one after a move with no other change, compare the declared schema with the one the old process ran.
