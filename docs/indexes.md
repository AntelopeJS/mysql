---
title: Indexes
description: How a declared index becomes an index of the database, the key columns that let JSON paths and text reach it on MySQL and MariaDB, and which queries it serves.
mode: reference
---

How each declared index becomes an index of the database, and which queries reach it. [Storage and schema](./storage.md) covers the tables and columns the index is built on.

These rules hold on every engine:

- **An index is scoped to an instance.** It leads with `_instance`, because every read that is not `CROSS_INSTANCE` carries `_instance = ?`. An index on `(_instance, price)` serves `_instance = '' AND price > 1000` as one range scan.
- **`crossInstance: true` adds an unprefixed twin**, whose name ends in `__g`, over the same keys without `_instance`. The twin serves a `CROSS_INSTANCE` read of the index. Without the flag, such a read stays correct but cannot use the index well. The first `getAll`, `between` or `orderBy` that names the index under `CROSS_INSTANCE` logs one warning per index per registration.
- **`unique: true` refuses a second row with the same key in one instance.** Two instances may share a key. The twin is never unique. Rows that lack a field of the key never conflict. A write that the index refuses throws `DuplicateKeyError`.
- **Writes wait for a unique index, and reads never do.** When a schema declares a unique index, its writes wait until the index phase has made its first pass, so no write can store a duplicate before the index exists. They also wait while another process builds it, and not at all once the catalog already holds it.
- **A dotted index field is a nested path.** In `fields: ["title.fr"]` the name is first looked up as a declared field. When no field has that exact name, the part before the first dot names a declared JSON field, and the rest is the path below it. When that part is not declared either, the whole name is a path below `_extra`. A path into a declared field that has no members, such as a `string`, is an error at registration.
- **An index never changes which rows match**, only how fast they are found. It can change the order of rows that no `orderBy` tells apart, in a sort by a [long text](#key-columns) on MySQL and MariaDB, and in [a `lookup` on a list](#what-reaches-an-index).

## PostgreSQL

A PostgreSQL index keys on the columns themselves, or on the expression a read of the field compiles to. It has no key columns, no width per part and no multi-valued form, and `multi: true` is a GIN index. [PostgreSQL](./engines/postgresql.md#indexes) lists its rules, and [how its builds run](./engines/postgresql.md#schema-convergence).

[SQLite](./engines/sqlite.md#indexes) keys its indexes the same way. [SQL Server](./engines/sqlserver.md#indexes) keys them on computed columns, as MySQL does on generated ones. Neither has a `multi` index over a list or an object.

The rest of this page is about MySQL and MariaDB, up to [What reaches an index](#what-reaches-an-index). A declared index there becomes an InnoDB index named after its index id. Index names are per table, so no table name is added. An id that reads as `PRIMARY` gets a digest suffix.

## Key columns

Every index part that is not a plain number, date or boolean column, and is neither `_id` nor the elements of a [multi-valued index](#unique-and-multi-valued-indexes), is one or two generated `VIRTUAL` columns named `__k_<field>_<digest>`. The index keys on those columns, and the compiler names them in its SQL, so the index serves the query on both engines. A `VIRTUAL` column stores nothing in the row, and adding one is instant. Its comment, `antelopejs:1:key:…`, records everything its definition depends on, and its name carries a digest of that, so a changed definition is a new column.

| Index part                                                                                                                                                       | Key columns hold                                                    |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| a declared `string` field                                                                                                                                        | its text                                                            |
| a declared `number`, `date` or `boolean` field, or `_id`                                                                                                         | none: the index keys on the column itself                           |
| a path a nested record declares a scalar, such as `title.fr` below `{ fr: "string" }`                                                                            | the JSON value at that path, as text, a number or a boolean by type |
| any other field or path: an undeclared field such as `sku`, a path below `_extra` or an `object` field, or a whole `object`, `any`, nested-record or array field | a value key: the value's kind, then the value, in two columns       |

A key column over a path typed `string` holds only a JSON string. A number or a boolean stored there holds NULL, so a string constant never matches a number.

**A value key keys a value by its kind, then by the value.** Its two columns are:

- **Text:** a one-character tag for the value's kind, followed by a string's text, or by an object's or an array's canonical JSON text. A number or a boolean holds the tag alone. A null and an absent value hold NULL.
- **Number:** a number's value, 0 or 1 for false and true, and 0 for any other value, a null included. An absent value holds NULL.

The tags follow the order MySQL sorts JSON values in, so an index over a value sorts it as `orderBy` sorts the same field without one: absent values first, then nulls, numbers by value, strings by code point, objects, arrays, and booleans, false before true. A descending sort reverses that order. Objects and arrays come back in no defined order among themselves, as MySQL leaves them.

`getAll` and `between` over a value key compare JSON values, exactly as the same field without an index does. `getAll(5)` finds the number 5 and not the string `"5"`, `getAll(true)` finds `true` and not `"true"`, and `getAll(null)` finds a stored null and not an absent value. `between(low, high)` keeps the values from `low` up to `high` in the order above, so `between(9, "B")` keeps the numbers from 9 and the strings below `"B"`. The index narrows the rows: a string or a date through the text column, its bound tagged as strings are, and a number or a boolean through the number column where the text column holds that kind's tag. A `between` bound that is an object, an array or a null narrows to the kinds it spans, and `getAll` by such a key tests every row of the instance.

**Prefix or exact.** A text key column of an index without `unique` holds `LEFT(value, w)`: a write never fails because of the index, even on an undeclared field. A comparison it serves also tests the full value, and ordering is exact up to `w` characters. A text key column of a `unique` index holds the exact value at most `w` characters wide, because uniqueness needs the whole value. A wider write fails with a message that names the field, the width and the index. A value key's text column spends one of its `w` characters on the tag, so it holds `w - 1` characters of a string, or of an object's or an array's JSON text.

**Width budget.** InnoDB keys are at most 3072 bytes, and the module counts four bytes per character. Every key leads with `_instance`, 512 bytes. Each number or date part takes 8 bytes, a boolean 1, `_id` 2048, and a value key's number column 8. What remains is split evenly between the text parts, a value key's text column among them:

```text fragment
w = floor((3072 - 512 - fixed bytes) / 4 / text parts)
```

One text part gets 640 characters, two get 320 each, and a text part beside `_id` gets 128. A value key alone gets 638, the tag included. A third text part makes each narrower instead of being refused. Registration refuses only an index whose fixed parts leave no character for a text part.

**Key columns.** InnoDB keys one index on at most 16 columns. `_instance` takes one, a value key two, and every other part one, so an index can key at most seven fields of no declared type. The module does not build an index that needs more. Registration logs a warning that names the index and the count, the schema still registers, and its table and every other index are built. Queries that name the index read the rows themselves, so they answer the same, only more slowly. A `unique` index left out refuses no duplicate, and the warning says so. Declaring the type of some of its fields brings each of those to one column.

## Unique and multi-valued indexes

- **`unique: true`** makes the `_instance`-led index `UNIQUE`. Rows that lack a field of the key hold NULL there. A value key refuses two equal values of any kind, such as the number 7 twice or `true` twice, and never two nulls. The number 7 and the string `"7"` do not conflict. When the server refuses to build the index, or a lock holds its build off past 6 attempts, or the index phase fails, the writes it would check are refused. See [A unique index the server refuses](#a-unique-index-the-server-refuses), [A unique index a lock holds off](#a-unique-index-a-lock-holds-off) and [An index phase that fails](#an-index-phase-that-fails).
- **`multi: true` over one declared `string[]` field is a multi-valued index on MySQL**, `CAST(JSON_EXTRACT(field, '$') AS CHAR(512) ARRAY)`. MySQL serves `value MEMBER OF (JSON_EXTRACT(field, '$'))` from it, and only that spelling: a test on the bare column does not use it. The index keys on the elements first and `_instance` second, because an empty list has no entry in it: MySQL reads an index that starts with `_instance` for every row of the instance, and then leaves out the rows whose list is empty. So `includes` on the field, and a `getAll` on the index, compile to the exact expression the index is built on, and the plan reads the elements part of the key on the `mysql:8.4` and `mysql:9.7` images. The server uses the index for a constant element only. A `lookup` or a join that tests each row's value against a list column compares a column of another row, which MySQL never serves from a multi-valued index, and it scans the instance's rows. An `includes` on a value read from below a field is not on the index either, since the index holds the field's own elements. An element longer than 512 characters, or an element that is an object, fails its write, as MySQL answers for any multi-valued index. Registration refuses `unique` with `multi` over an array field. `multi` over any other field, an array of numbers included, is an ordinary index over the whole value. MariaDB [has no multi-valued index](./engines/mariadb.md), so registration leaves one out with a warning.

## A unique index a lock holds off

This happens on MySQL, MariaDB and SQL Server. The statement that builds an index waits for every transaction that has used its table, and the index phase gives each attempt 5 s. When a long transaction holds the table through 6 attempts, the phase logs a warning that names the index. It treats the index as unbuilt and goes on to the schema's other tables. The writes the index would check are then refused with this error, and every other write to the schema goes through:

```text fragment
Write refused: unique index '{indexId}' on '{schema}.{table}' is not built, because a transaction holds the table ({the server's message}), so a write that adds rows or sets {fields} could store the duplicate it exists to refuse. It is built once that transaction ends, and the write can be run again then
```

The phase then tries the index again, one attempt per pass, after a pause that doubles from 1 s up to 30 s. Each pass takes the schema's indexes lock and gives it back. A later pass waits 1 s for the lock, doubled at each pass up to the 5 s of the first pass, because every statement on the table, a read included, queues behind it while it waits. A table whose transactions keep overlapping thus still gets its index, as it would from the first pass. A read that the pool makes wait for a connection, such as one on another table while many reads queue, waits as long. Once a pass builds the index, it logs that the writes go through again, and they do. Nothing needs cleaning up. Unregistering the schema, or disconnecting, stops the passes. Registering it again ends them after their current statement, and the new registration's phase builds what it declares. When the transaction stored duplicates through another client meanwhile, the server refuses the build once the lock is gone, and the index becomes [a unique index the server refuses](#a-unique-index-the-server-refuses).

## An index phase that fails

On MySQL, MariaDB and SQL Server, the server can refuse a statement of the phase that builds no index, such as a catalog read once the account has used up its `MAX_QUERIES_PER_HOUR`. The phase then cannot tell which unique indexes exist, so the writes that any of them would check are refused:

```text fragment
Write refused: unique index '{indexId}' on '{schema}.{table}' is not built, because the phase that builds it failed ({the server's message}), so a write that adds rows or sets {fields} could store the duplicate it exists to refuse. The phase tries again until it succeeds, and the write can be run again then
```

Each failed attempt logs a warning, and the next starts after a pause that doubles from 1 s up to 30 s. A phase that had already found every unique index in the catalog refuses no write.

## A unique index the server refuses

This is what MySQL, MariaDB and SQL Server do. On PostgreSQL and SQLite, [the writes go through](./engines/postgresql.md#schema-convergence) and nothing refuses a duplicate until the index is built.

The server can refuse to build a declared unique index. It refuses with errno 1062, or 1505 on SQL Server, when rows of one instance already share a key. MySQL and MariaDB refuse with errno 1071 when the key is longer than the server allows. The index phase logs a warning that names the index and quotes the server's message. It then builds the other indexes and ends. A refused build is not tried again until the schema registers again. A build that the server stops, by a restart, a `KILL` or a lost connection, is a different case: the phase tries it again on the pool, and writes wait for it.

Until a later registration builds the index, the writes that it would check fail with this error:

```text fragment
Write refused: unique index '{indexId}' on '{schema}.{table}' is not built, because the server refused it ({the server's message}), so a write that adds rows or sets {fields} could store the duplicate it exists to refuse. Remove the rows it refuses, then register the schema again
```

These writes are refused:

- every `insert`, upserts included, because every row it adds goes into the index;
- every `replace`, because it states every column;
- every `update` whose function returns a whole document, such as `update((row) => row.merge({ ... }))`, because it assigns every column. An `update` whose function returns an object literal assigns only the keys it names;
- an `update` or an atomic update that sets a field the index keys on. A field that no column declares is stored in `_extra`, so an index on such a field refuses every write that sets any undeclared field.

Reads, deletes and other updates that set none of the index's fields go through. The server checks a unique index only when a row enters it or its key changes, so these writes cannot store a duplicate. They stay open so that you can clean the table through the module.

To build the index:

1. Find the rows that share a key in one instance. The server's message quotes the first key it found. Group the table's rows by `_instance` and by the indexed columns. For a field that the index keys on through a `__k_` key column, `SHOW CREATE TABLE` names that column.
2. Remove or change the extra rows. A `delete` through the module works. An `update` that sets the indexed field is refused, so change those values with SQL.
3. Register the schema again, for example by restarting the process. Its index phase builds the index, and writes go through again. Each process keeps refusing these writes until it registers the schema again itself, even after another process has built the index, so restart every process that serves the schema.

## What reaches an index

On every engine, these operations reach an index: `get`, `getAll` and `between` on an index, `orderBy` on an index, a comparison (`eq`, `lt`, `le`, `gt`, `ge`) with a field an index leads with, a join on such a field, and a `lookup` through its other key.

On MySQL and MariaDB, a comparison whose operand reads an indexed field or path names the key column that holds it, so its index narrows the rows, and a test of the value itself decides them. Over a value key, a comparison as a string names the text column, and one as a number or a boolean names the number column. `orderBy` on a prefix key column sorts rows that share their first `w` characters in no defined order.

A `lookup` whose local key is a list looks each element up in the other table's primary key when the other key is `_id`, or in an index that starts with the other key. The other key must be a declared string, number, boolean or date. On any other key, the lookup tests every row it reads against each list. Two cases depend on the engine:

- **A query of the other table under `CROSS_INSTANCE`.** PostgreSQL uses an index declared `crossInstance: true`. MySQL and MariaDB test every row.
- **External mode.** PostgreSQL uses a B-tree index over the whole table that starts with the other key's column, whatever the column's type. MySQL and MariaDB use an index that starts with the other key's column, when the column is a text, an integer, a `DECIMAL`, a `FLOAT`, a `DATE`, a `DATETIME` or a `TIMESTAMP`. They test every row on any other column, and MariaDB does on an `ENUM`. SQL Server uses one for a column of any type but `text`, `ntext` and `xml`. SQLite uses an index that starts with the other key's column, when the other key is declared a string or a number and the column has a declared type. Every engine tests every row on the `_id` of a composite key. An element found through an index [compares in the column's own type](./external-mode.md#values), so a value that a read rounds, such as a 64-bit integer beyond 2^53 declared `number` or an instant with microseconds, does not equal the rounded value. On SQLite, the same holds for a text or a blob in a column declared `number`, and for a blob or an infinite number in a column declared `string`.

The rows come back in the looked-up query's own order. On MySQL and MariaDB, rows found through an index then come by `_id`. PostgreSQL gives rows tied on that order no order of their own.

Declaring a field and an index on it is the most useful thing you can do for query performance. A path that no index names is read out of the JSON column on every row.
