---
title: Storage on PostgreSQL
description: What a registered schema becomes in PostgreSQL, which queries its indexes serve, and how registration converges its tables and indexes.
mode: reference
---

This page lists what the module stores on PostgreSQL that it stores differently on MySQL and MariaDB. [Storage and schema](./storage.md) covers what holds on every engine.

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
- **`_id` and `_instance` are `text`.** The module sets no limit on the length of either.
- **The module keeps its own tables in a schema named `__antelope`.** `instances` is the instance registry. `changes` and `changes_reaped` belong to [change feeds](./change-feeds-postgres.md).
- **A table that has an `_id` column counts as the module's.** Registration refuses any other table, and any view, at a name it derives.

Arrays are `jsonb`, not native `text[]`. The `jsonb` operator `->` counts from 0, as the interface's array indexing does. `jsonb_array_elements` handles nested and mixed arrays the same way, and one GIN index serves containment over any of them.

**A number keeps the double you wrote**, except a negative zero in `jsonb`, which has no sign for it. `-0` reads back as `0`.

## Indexes

A declared index becomes a real index that keys on the columns themselves, or on the expression that a read of the field compiles to. There are no generated columns. The key of one row, `_id` included, must fit in a btree index entry, about 2,700 bytes after compression, and PostgreSQL refuses a write past that.

- **Secondary btree indexes lead with `_instance`**, because every read that is not `CROSS_INSTANCE` carries `WHERE _instance = $1`. An index on `("_instance", "price")` serves `_instance = '' AND price > 1000` as one range scan. Its name is `<table>_<index>`.
- **`crossInstance: true` adds an unprefixed twin**, `<table>_<index>__g`, over the same keys without `_instance`.
- **`unique: true` makes the `_instance`-led index a `UNIQUE` one.** Rows that lack a field of the key hold NULL there and never conflict. A JSON null under an undeclared field is a value, so the index refuses a second one in the same instance.
- **`multi: true` maps to GIN** over one declared field that `jsonb` holds: a list, a nested record, an `object` or an `any`. A GIN index keys on the column alone, with no leading `_instance`. It already serves both kinds of read, so `crossInstance` changes nothing for it. `multi` over any other field is a btree index. Registration refuses `unique` with `multi` over a `jsonb` field, because GIN cannot be unique.
- **A dotted name is a nested path**, as on every engine. The index keys on the same expression the read compiles to, so it serves that read. A `date` member below a declared field is the exception. PostgreSQL cannot index its typed read, so the index keys on the stored JSON member. It still enforces `unique`, and it serves no read.
- **An index keys on at most 32 columns**, `_instance` included. Registration logs a warning for an index that needs more, and builds the rest.

These operations reach an index: `filter` and `orderBy` on a declared field, `get`, `getAll`, `between`, a `joinInner` condition, and a `lookup` through its other key. A `lookup` also reaches the index when the looked-up query only plucked its columns, because the module tests the key below that projection. After a projection that computed its members, a `map`, a `slice` or a `distinct`, each row on the left scans the other table once.

A `lookup` whose local key is a list looks each element up in an index when the other key is `_id` or a declared scalar field. Against an undeclared other key, and under `CROSS_INSTANCE`, it tests every row it reads against each list.

An undeclared key has no declared type to compare by. Without a declared index over it, a read of it scans the instance's rows.

## Schema convergence

The [table of changes](./storage.md#schema-convergence) holds on PostgreSQL, apart from its key column and trigger rows. PostgreSQL applies a changed index by building the new one beside the old one.

**Schemas, tables, columns and backfills converge in one transaction.** A schema is ready for queries as soon as that transaction commits, and a stop part way leaves nothing behind. When you add a field to a schema that already has rows, the existing values move from `_extra` into the new column in the same transaction. A value that the column cannot hold, such as the wrong JSON type for the declared one, stays in `_extra`, where a read of the whole row still answers it. The statement timeout does not apply to convergence.

**A transaction-scoped advisory lock per schema serializes that phase between processes.** The process that goes second waits for the first to commit, reads the catalog again, and finds nothing left to do. When another process is building an index on a table that the transaction has to alter, the transaction ends, gives its connection back, and starts again after a pause of 10 ms, doubled up to 500 ms. The transaction waits for a lock on a table as long as another session holds it. When a deadlock or a `lock_timeout` that you set ends it, it starts again, up to 6 attempts in all.

**The module builds every secondary index with `CREATE INDEX CONCURRENTLY`**, a GIN one included, so a table keeps taking reads and writes while an index is added to it. The index phase runs after the transaction, in the background, under a session-level advisory lock per schema. A process that finds this lock held asks for it again every second, on a connection that it gives back at once. It then reads the catalog and builds what the first process left out. It drops nothing in that case, because the first process may run a newer definition.

- An index whose definition changed, `unique` added or removed included, keeps serving while the module builds its replacement under `<name>__next`. Only once the replacement is complete does the module drop the old index and rename the replacement.
- An index that a stopped build left `INVALID` (`pg_index.indisvalid = false`) serves no read. The next index phase drops it and builds it again.
- The module skips an index the server refuses to build, logs a warning, and goes on to the others. The next registration tries it again. The previous index, if any, keeps serving.
- When the server stops the phase, by a restart, a lost connection or a cancelled statement, the phase starts again after a pause of 1 s, doubled up to 30 s.
- Under `destructive`, a column type change rewrites the table under an exclusive lock. The module drops the indexes whose definition changes, or that nothing declares any more, inside the transaction before the `ALTER`.

**A refused unique index does not close the table to writes.** If rows of one instance already share a key, the build fails with a duplicate. Writes wait for the first pass of the index phase, then go through, and the index refuses no duplicate until a registration builds it. MySQL and MariaDB [refuse those writes instead](./indexes.md#a-unique-index-the-server-refuses). Remove the duplicates, then register the schema again.

**The module recognizes its own indexes by a signature in the index comment.** It owns every name it derives: `<table>_<index>`, its `__g` twin, and each of them with `__next`. An index at any other name is left alone. At one of these names it is treated as the module's own, so it is replaced, or dropped at a `__next` name. The module cannot tell such an index from one of its own builds that stopped between `CREATE INDEX CONCURRENTLY` and the `COMMENT ON INDEX` that signs it. Give a hand-made index a name outside this pattern, such as `users_email_by_hand` beside a declared index `email` on `users`.
