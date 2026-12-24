---
title: Behaviour on PostgreSQL
description: Reference for the queries that answer in a way of their own on PostgreSQL, from null fields and sorting to contended writes and regular expressions.
mode: reference
---

This page lists what queries answer on PostgreSQL alone. [Behaviour worth knowing](./behaviour.md) covers every engine, and [sets PostgreSQL beside MySQL and MariaDB](./behaviour.md#where-the-engines-differ).

## Reading a value

| Behaviour                                                             | Detail                                                                                                                                                                                                                   |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A declared field with no value reads as `null` in a whole table row   | `get`, `filter`, `orderBy` and the other stages that answer the table's own rows give the key with `null`. A `map`, a `pluck`, a `merge`, a `lookup`, a group or a change feed builds a document, and leaves the key out |
| A field whose column could not take its stored value reads that value | `_extra` keeps it, and a whole table row answers it under the field's name. A filter on the field reads the column, which holds NULL                                                                                     |
| `-0` reads back as `0`                                                | `jsonb` has no negative zero, and the module binds a number without that sign                                                                                                                                            |
| A `number` column can hold `Infinity`                                 | A whole table row answers it. A document built from the row leaves the key out, since JSON cannot spell it                                                                                                               |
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

An `update`, a `replace` or a `delete` of several rows locks each row as it changes it, in the order its plan reaches the rows. Two writers that select the same rows in opposite orders would deadlock, and PostgreSQL looks for a deadlock only after `deadlock_timeout`, one second by default. So the module has them take turns:

1. The statement sets `lock_timeout` to 250 ms for itself, and gives up when it waits longer for a row that another writer holds.
2. The module runs it again with a statement that first locks all its rows in the order of their key, without that limit. Two such writers queue.

The server logs `canceling statement due to lock timeout` for each write that gave up. The line names a statement that ran again, not a lost write. A write of one row by `get(id)` waits for the row without the 250 ms limit.

A batch `insert` with a conflict mode writes its documents in the order of their `_id`, so two batches of the same keys queue too. It still answers the ids in the order you gave them. A deadlock with a transaction from outside the module still runs the write again, up to [twelve attempts](./behaviour.md#writing).

A `delete` under `CROSS_INSTANCE` also sets `hash_mem_multiplier` to 8 for itself, or keeps yours where it is higher. The keys of a large delete can then take 8 times `work_mem` in memory, which is 32 MB with the default settings.

A write reads its selection once, when its statement starts. When it then waits for a row and the row leaves the selection meanwhile, it writes the row anyway, with new values computed from the row as it now stands. A statement that gave up and runs again reads its selection again. So a `filter(…).slice(0, 5).update(…)` that several workers use to claim jobs can give one job to two of them. Claim a job with [`atomicMutation`](./behaviour.md#atomic-single-record-mutations), which tests its condition on the row it has locked.

## Matching text

| Behaviour                                                      | Detail                                                                                                                                                                                                                                         |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `match` uses PostgreSQL's regex engine                         | A literal pattern reads as in JavaScript: `.`, `\d`, `\w`, `\s`, `\b`, their negations and a hyphen in a class are [translated as on MySQL](./behaviour.md#matching-text-on-mysql-and-mariadb). Everything else is read as PostgreSQL reads it |
| A named capture group or `\p{…}` fails the query               | PostgreSQL's engine has neither                                                                                                                                                                                                                |
| `match` on a declared number, boolean or date matches its text | A declared `42` matches `^4`. A value read out of JSON that is not a string answers false                                                                                                                                                      |
| `"".split()` answers `[]`                                      | JavaScript, MySQL and MariaDB answer `[""]`                                                                                                                                                                                                    |
