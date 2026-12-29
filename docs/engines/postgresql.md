---
title: PostgreSQL
description: Reference for running on PostgreSQL, from the storage layout, the indexes and convergence to null fields, sorting, contended writes, regular expressions and external mode.
mode: reference
---

This page lists what the module does differently on PostgreSQL. [Change feeds on PostgreSQL](./postgresql-change-feeds.md) has a page of its own, and [Configuration](../configuration.md#options-on-postgresql) lists the options.

## Storage layout

A registered schema produces ordinary tables that you can inspect and query directly:

```sql
CREATE SCHEMA "shop";
CREATE TABLE "shop"."items" (
  "_id"       text  NOT NULL,
  "_instance" text  NOT NULL DEFAULT '',
  "name"      text,
  "price"     double precision,
  "paid"      boolean,
  "at"        timestamptz,
  "tags"      jsonb,                      -- declared "string[]"
  "title"     jsonb,                      -- declared "object"
  "_extra"    jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY ("_instance", "_id")
);
CREATE INDEX CONCURRENTLY "items_name" ON "shop"."items" ("_instance", "name");
```

- **One PostgreSQL schema per AntelopeJS schema id.** Its name is `<schemaPrefix><schemaId>`, and the table keeps the name of the interface table. Set `schemaPrefix` when several applications share one database.
- **PostgreSQL limits a name to 63 bytes.** The module cuts a longer schema, table, column or index name to 55 bytes, then adds `_` and 7 hex digits of the SHA-256 of the whole name. Registration refuses two objects that reach one name. Names compare with case, so `Price` and `price` are two columns.
- **The module keeps its own tables in a schema named `__antelope`.** `instances` is the instance registry. `changes` and `changes_reaped` belong to [change feeds](./postgresql-change-feeds.md).
- **The module sets no limit on the length of `_id` or `_instance`**, which are `text`.
- **A table that has an `_id` column counts as the module's.** Registration refuses any other table, and any view, at a name it derives.

Arrays are `jsonb`, not native `text[]`. The `jsonb` operator `->` counts from 0, as the interface's array indexing does. `jsonb_array_elements` handles nested and mixed arrays the same way, and one GIN index serves containment over any of them.

## Indexes

A declared index becomes a real index that keys on the columns themselves, or on the expression that a read of the field compiles to. There are no generated columns. The key of one row, `_id` included, must fit in a btree index entry, about 2,700 bytes after compression, and PostgreSQL refuses a write past that.

- **A secondary btree index is named `<table>_<index>`**, and leads with `_instance`.
- **`crossInstance: true` adds an unprefixed twin**, `<table>_<index>__g`, over the same keys without `_instance`.
- **`unique: true` makes the `_instance`-led index a `UNIQUE` one.** Rows that lack a field of the key hold NULL there and never conflict. A JSON null under an undeclared field is a value, so the index refuses a second one in the same instance.
- **`multi: true` maps to GIN** over one declared field that `jsonb` holds: a list, a nested record, an `object` or an `any`. A GIN index keys on the column alone, with no leading `_instance`. It already serves both kinds of read, so `crossInstance` changes nothing for it. `multi` over any other field is a btree index. Registration refuses `unique` with `multi` over a `jsonb` field, because GIN cannot be unique.
- **An index on a `date` member below a declared field serves no read.** PostgreSQL cannot index the typed read of one, so the index keys on the stored JSON member. It still enforces `unique`.
- **An index keys on at most 32 columns**, `_instance` included. Registration logs a warning for an index that needs more, and builds the rest.

[What reaches an index](../indexes.md#what-reaches-an-index) lists the operations. A `lookup` or a join also reaches one below a `map`, `pluck` or `without` that keeps the key. Each left row can scan the other table after a computed key, a second `map`, a `slice` or a `distinct`, and by a declared field after a `merge` or a join's `without`.

A `filter` on `ValueProxy.constant(list).includes(row.key("price"))` reaches the index of `price` when every value of the list has the type of the field. It compiles to `price = ANY (…)`. A list that holds a `null`, a value of another type or a number beyond `Number.MAX_SAFE_INTEGER` is compared as JSON instead, and reaches no index.

## Schema convergence

The [table of changes](../storage.md#schema-convergence) holds on PostgreSQL, apart from its key column and trigger rows. PostgreSQL applies a changed index by building the new one beside the old one.

**Schemas, tables, columns and backfills converge in one transaction.** A schema is ready for queries as soon as that transaction commits, and a stop part way leaves nothing behind. When you add a field to a schema that already has rows, the existing values move from `_extra` into the new column in the same transaction. A value that the column cannot hold, such as the wrong JSON type for the declared one, stays in `_extra`. The statement timeout does not apply to convergence.

**A transaction-scoped advisory lock per schema serializes that phase between processes.** When another process is building an index on a table that the transaction has to alter, the transaction ends, gives its connection back, and starts again after a pause of 10 ms, doubled up to 500 ms. The transaction waits for a lock on a table as long as another session holds it. When a deadlock or a `lock_timeout` that you set ends it, it starts again, up to 6 attempts in all.

**The module builds every secondary index with `CREATE INDEX CONCURRENTLY`**, a GIN one included, so a table keeps taking reads and writes while an index is added to it. The index phase runs after the transaction, in the background, under a session-level advisory lock per schema. A process that finds this lock held asks for it again every second, on a connection that it gives back at once. It then reads the catalog, builds what the first process left out, and keeps an index that its own schema does not declare, because the first process may run a newer definition.

- An index whose definition changed, `unique` added or removed included, keeps serving while the module builds its replacement under `<name>__next`. Only once the replacement is complete does the module drop the old index and rename the replacement.
- An index that a stopped build left `INVALID` (`pg_index.indisvalid = false`) serves no read. The next index phase drops and rebuilds it.
- The module skips an index the server refuses to build, logs a warning, and tries it again at the next registration. The previous index, if any, keeps serving.
- When a restart, a lost connection or a cancelled statement stops the phase, it starts again after a pause of 1 s, doubled up to 30 s.
- Under `destructive`, a column type change rewrites the table under an exclusive lock. The module drops the indexes whose definition changes, or that nothing declares any more, inside the transaction before the `ALTER`.

**A refused unique index does not close the table to writes.** If rows of one instance already share a key, the build fails with a duplicate. Writes wait for the first pass of the index phase, then go through, and the index refuses no duplicate until a registration builds it. MySQL and MariaDB [refuse those writes instead](../indexes.md#a-unique-index-the-server-refuses). Remove the duplicates, then register the schema again.

**The module recognizes its own indexes by a signature in the index comment.** It owns every name it derives: `<table>_<index>`, its `__g` twin, and each of them with `__next`. An index at any other name is left alone. At one of these names it is treated as the module's own, so it is replaced, or dropped at a `__next` name. The module cannot tell such an index from one of its own builds that stopped between `CREATE INDEX CONCURRENTLY` and the `COMMENT ON INDEX` that signs it. Give a hand-made index a name outside this pattern, such as `users_email_by_hand` beside a declared index `email` on `users`.

## Reading a value

| Behaviour                                                             | Detail                                                                                                                                                                                                                   |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A declared field with no value reads as `null` in a whole table row   | `get`, `filter`, `orderBy` and the other stages that answer the table's own rows give the key with `null`. A `map`, a `pluck`, a `merge`, a `lookup`, a group or a change feed builds a document, and leaves the key out |
| A field whose column could not take its stored value reads that value | `_extra` keeps it, and a whole table row answers it under the field's name. A filter on the field reads the column, which holds NULL                                                                                     |
| `-0` reads back as `0`                                                | `jsonb` has no negative zero, and the module binds a number without that sign                                                                                                                                            |
| A `number` column can hold `Infinity`                                 | A whole table row answers it. A document built from the row leaves the key out, since JSON cannot spell it                                                                                                               |
| A stored number no double holds reads as `null`                       | Such as `1e400` in a text                                                                                                                                                                                                |
| A text that PostgreSQL reads as an instant reads as a date            | That includes words such as `now` and `infinity`. The session is pinned to `TimeZone = 'UTC'` and `DateStyle = 'ISO, MDY'`, so a stored text reads the same way whatever the server's settings are                       |
| A date part in an unknown time zone fails the query                   | PostgreSQL brings its own time zone data, so there is nothing to load                                                                                                                                                    |

## Selecting rows

| Behaviour                                              | Detail                                                                                                                                                                                 |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NULL sorts as the highest value                        | An ascending `orderBy` puts rows without the field last, and a descending one first                                                                                                    |
| Text sorts by the database's collation                 | `"bulb"` can sort before `"Vase"`. `eq` still tells `"vase"` from `"Vase"` under a deterministic collation, the default. A database created with the collation `C` sorts by code point |
| A value of no declared type compares as `jsonb` does   | By type first: null, strings, numbers, booleans, arrays, objects. An absent value is SQL NULL and sorts last                                                                           |
| `includes` on a value that is not a list finds nothing | A stored `1` does not include `1`                                                                                                                                                      |

## Shaping a stream

| Behaviour                                                         | Detail                                                                                     |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `without` over an _array_ removes matching **elements**, not keys | `["a","b"]` without `"a"` is `["b"]`. It is what the `jsonb` operator `-` does to an array |

## Writes that contend

An `update`, a `replace` or a `delete` of several rows locks each row as it changes it, in the order its plan reaches the rows. Two writers that select the same rows in opposite orders would deadlock, and PostgreSQL looks for a deadlock only after `deadlock_timeout`, one second by default. So they take turns:

1. The statement sets `lock_timeout` to 250 ms for itself, and gives up when it waits longer for a row that another writer holds.
2. The module runs it again with a statement that first locks all its rows in the order of their key, without that limit. Two such writers queue.

The server logs `canceling statement due to lock timeout` for each write that gave up, though it ran again. A write of one row by `get(id)` waits without that limit.

A batch `insert` with a conflict mode writes its documents in the order of their `_id`, so two batches of the same keys queue too. Under `conflict: "update"`, documents that name different fields go in separate groups, each in that order. It still answers the ids in the order you gave them. A deadlock with a transaction from outside the module still runs the write again, up to [twelve attempts](../behaviour.md#writing).

A write with a `slice` also sets `hash_mem_multiplier` to 8 for itself, or keeps yours if higher. Its keys can then take 32 MB with the default `work_mem`.

When a row changes while a write waits for it, the server tests the instance and every filter again, whether it stands before or after a `slice`. A row that left the selection is neither written nor counted. Any other gets values computed from the changed row.

A write with a `slice` picks its rows before it waits. No other row replaces one that left the selection, and the order is not tested again. So workers that claim jobs with `filter(…).slice(0, 5).update(…)` never claim one twice when the update makes it leave the filter, but can get fewer than five.

## Matching text

| Behaviour                                                      | Detail                                                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `match` uses PostgreSQL's regex engine                         | A literal pattern reads as in JavaScript: `.`, `\d`, `\w`, `\s`, `\b`, their negations, `\x41`, `\u0041`, `[^]`, `[]`, hyphens in classes and literal braces are [translated as on MySQL](../behaviour.md#matching-text-on-mysql-and-mariadb). Everything else is read as PostgreSQL reads it |
| A named capture group or `\p{…}` fails the query               | PostgreSQL's engine has neither                                                                                                                                                                                                                                                               |
| `match` on a declared number, boolean or date matches its text | A declared `42` matches `^4`. A value read out of JSON that is not a string answers false                                                                                                                                                                                                     |
| `"".split()` answers `[]`                                      | JavaScript, MySQL and MariaDB answer `[""]`                                                                                                                                                                                                                                                   |

## External mode

This section lists what [external mode](../external-mode.md) does on PostgreSQL alone. What that page does not name as specific to MySQL and MariaDB holds here too.

```typescript fragment
{
    mode: "external",
    url: "postgres://dms_reader@client-db:5432/erp",
}
```

### Relations

The schema id is the PostgreSQL schema, and the table id is a table, a partitioned table, a view, a materialized view or a foreign table. The module quotes names with double quotes, as in `"sales"."accounts"`. Registration reads `pg_catalog` and runs no statement on the relation.

A column whose type is a domain reads as the type under the domain. A domain over another domain is not read.

### Values

| Declared        | Columns it reads                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `string`        | `text`, `varchar`, `char`, `name`, `citext`, `uuid`, enums, `inet`, `cidr`, `macaddr`, `macaddr8`, `time`, `timetz`, `smallint`, `integer`, `bigint` and `numeric` |
| `number`        | `smallint`, `integer`, `bigint`, `numeric`, `real` and `double precision`                                                                                          |
| `boolean`       | `boolean`                                                                                                                                                          |
| `date`          | `timestamp with time zone`, `timestamp without time zone` and `date`                                                                                               |
| `object`, `any` | `jsonb` and `json`                                                                                                                                                 |
| a list          | an array, as listed below                                                                                                                                          |

A list of strings reads an array of `text`, `varchar`, `name`, `citext` or `uuid`. A list of numbers reads an array of an integer type, `numeric`, `real` or `double precision`. A list of booleans reads `boolean[]`, and a list of objects `jsonb[]`. An array column is readable and not writable.

Registration accepts these pairings with a warning:

| Declared | Column                        | Warning                                                                                  |
| -------- | ----------------------------- | ---------------------------------------------------------------------------------------- |
| `number` | `bigint`                      | a bigint beyond 2^53 loses precision as a number; declare it string to read it exactly   |
| `number` | `numeric`                     | a numeric loses precision as a number; declare it string to read it exactly              |
| `number` | `real`                        | a real widened to a number is not the decimal it was written as                          |
| `date`   | `timestamp with time zone`    | microseconds are truncated to milliseconds                                               |
| `date`   | `timestamp without time zone` | a timestamp without time zone is read as UTC; microseconds are truncated to milliseconds |
| `object` | `json`                        | json is read as jsonb: duplicate keys, key order and whitespace are not kept             |

An array of `bigint`, `numeric` or `real` read as a list of numbers warns as its element does.

- A value compared with a `uuid`, an enum, `inet` or another column read through its text is cast to the column's type only where the server takes it as input. A malformed uuid or an unknown enum label matches nothing.
- Equality with an integer column matches only a whole number in range. An ordering with a fraction rounds toward the operator, so `n > 5.5` reads as `n > 5`.
- An enum compares and sorts in its declared order.
- A comparison with a `citext` column ignores case, as the column does.

### Keys

A key column may be text, `char`, `citext`, `uuid`, an enum, a type read through its text, an integer, `numeric`, `boolean`, a date or a timestamp. A `real`, `double precision`, `json`, `jsonb` or array column is never part of a key. A unique index counts as a key only when it is valid, has no `WHERE` and keys on columns only.

A `timestamp with time zone` key reads as the server spells it in UTC, such as `"2026-01-01 10:00:00.123456+00"`.

A view and a foreign table have no key. A declared index counts as serving a read only when it is a valid btree index without a `WHERE` and without an expression.

### Writing

- An `insert` that leaves out a key column that the database fills answers the key it generated, whatever fills it: an identity column, a `serial` or a `DEFAULT` such as `gen_random_uuid()`.
- The database fills generated columns and identity columns `GENERATED ALWAYS`. An array column is read-only in this version. `update` and `replace` ignore a value for any of them, and `insert` refuses it.
- Before it writes, the module asks the server with `pg_input_is_valid` whether each value fits its column. That covers a string too long for `varchar(n)` or `char(n)`, a malformed uuid, an unknown enum label, and a number beyond `numeric(p,s)`. It checks that a number for an integer column is whole and in range. Otherwise the write fails with `Field '{path}' cannot hold {value}: the column is {type}`.
- PostgreSQL text holds no NUL character, so a key part cannot hold one.
- A null over a date that no JavaScript `Date` holds (`infinity`, `-infinity` or one past 275760-09-13) fails as `invalid` and names the column, since a row read and sent back as JSON holds `null` there. A field that `replace` leaves out counts as one, unless its column has a default. To clear the column, write another date first.

### The account and its grants

Give the account `USAGE` on the schema, `SELECT` on what it reads, the writes it should make, and `USAGE` on the sequences that fill its keys:

```sql
CREATE ROLE dms_client LOGIN PASSWORD '…';
GRANT USAGE ON SCHEMA sales TO dms_client;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO dms_client;
GRANT INSERT, UPDATE, DELETE ON sales.orders, sales.customers TO dms_client;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA sales TO dms_client;
```

The module reads what the account may do with `has_table_privilege`, which counts the privileges of `PUBLIC` and of inherited roles. The account cannot see a relation in a schema it has no `USAGE` on. A relation the account may `SELECT` on some columns only is not readable as a whole.

### The catalog

- `Info` answers the engine `postgresql`, `current_database()` as the database and `current_user` as the role.
- A relation's kind is `table`, `partitioned`, `view`, `materialized` or `foreign`. The catalog lists a partitioned table, not its partitions.
- A relation's row estimate is the server's statistics once `ANALYZE` has run, and its live tuples before then. A partitioned table's estimate is the sum of its partitions'. A view's estimate comes from its plan.
- A column is an identity `always` or `by default` as `GENERATED ALWAYS` or `GENERATED BY DEFAULT` declares it. A `serial` column is no identity.
- A profile's transaction is a `BEGIN READ ONLY` whose timeouts are `SET LOCAL`. Each measure runs under a savepoint, so a failed measure leaves the others running.
- A measure's failure `code` is the server's SQLSTATE, such as `25006` for a write in a read-only transaction.
- A table, a partitioned table or a materialized view estimated above one million rows is sampled with `TABLESAMPLE SYSTEM`, the same blocks every time. A view or a foreign table above that size is read up to its first 100,000 rows.
- The range of an enum column follows the enum's label order, also through a domain over an enum.
- A profile reads no value from `pg_stats`.
