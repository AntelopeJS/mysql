---
title: Group callbacks
description: Reference for what the callback of a `group` can read beside its key and its stream, nested queries and aggregates of the group's rows, and what MariaDB refuses.
mode: reference
---

## Queries inside the callback

A `group` callback can hold a query of its own, such as `Owners().map(...)` inside it, and a `group` can sit inside another query. The module compiles both into one statement. The key, the stream and an outer row then answer the right rows wherever the callback reads them, with three exceptions on MariaDB.

MariaDB answers another group's rows for these reads of the stream, so the module refuses them there with `ANTELOPEJS_MYSQL_NESTED_GROUP_READ` while it builds the statement. MySQL and PostgreSQL answer them. `s` is the group's stream.

| Where the callback reads `s`                                  | Example                                                                                                   |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| In a group nested in the callback                             | `Owners().group("take", (owners, take) => ({ take, c: s.count() }))`                                      |
| In the callback of a `map` over an array, at any depth        | `ValueProxy.constant([1, 2]).map(() => s.count())`                                                        |
| In a query nested in the callback over ordered or sliced rows | `Owners().orderBy("take").slice(0, 2).map((o) => ({ t: o.key("take"), r: s.map((i) => i.key("slug")) }))` |

Of the array stages, only `map`'s callback is refused, along with anything nested in it, such as `ValueProxy.constant([1, 2]).map((x) => ValueProxy.constant({ a: 1 }).merge({ n: s.count() }).values().sum())`. MariaDB answers a read of `s` in the bounds of a `slice` and in the callback of a `filter`, as in `ValueProxy.constant([1, 2, 3]).slice(0, n)` or `.filter((x) => x.gt(n))` where `n` reads `s.count()`, unless a `map` encloses it.

The message is `A group's stream is read in {where}, which MariaDB answers with another group's rows. Read the stream in the group's own select, or run a query per group`.

## An aggregate of the rows inside a callback over them

A `filter` or a `map` of the group's rows can read another aggregate of the same rows, such as `s.filter((r) => r.key("n").ge(s.avg("n"))).count()`. Each engine computes the inner aggregate once per group. An inner aggregate that reads the row outside it, the group's key or a third aggregate, as in `s.map((r) => s.filter((q) => q.key("n").lt(r.key("n"))).count())`, runs once per row of the group, so its cost grows with the square of the group's size.

On MariaDB, such a query fails with `Unknown column` where the group sits inside another query and that query's row filters the grouped rows. Run a query per outer row there.
