---
title: MariaDB performance
description: How fast MariaDB 11.8 and 12.3 read nested fields beside MySQL and PostgreSQL, and why.
mode: reference
---

The nested-field benchmark in [`bench/RESULTS.md`](../bench/RESULTS.md) runs on MariaDB 11.8 and 12.3 beside MySQL and PostgreSQL (`postgres:18-alpine`). A declared index serves every read it serves on MySQL, in 0.4 to 1.6 ms. Without an index, MariaDB takes 2.5 to 44 times PostgreSQL's time on 15 of the 26 queries in the latest run, and [`bench/findings.md`](../bench/findings.md) gives the cause of each:

- MariaDB stores JSON as text, so reading a path costs more the longer the document is. One `JSON_EXTRACT` of a 430-byte document over 100,000 rows takes about 110 ms, against 16 ms on `mysql:8.4`. A filter that compares a read with a string tests its `JSON_VALUE` first, which took about a third of that on the bench's documents.
- MariaDB has no hash join at its default `join_cache_level`. A join no index serves evaluates its condition once per pair of rows in the join buffer.
- A sort over a value of no declared type reads the document once per term of MySQL's JSON order.
- A `merge()` reads the whole text of the row several times for each of its keys, about 1.3 ms for a row of 6 KB. So a page sorted by a field the `merge()` sets, as in `map((row) => row.merge({ label: … })).orderBy("label").slice(0, 30)`, is sorted by the field first, and only its own rows are merged. One more `map()` right before the sort may read the field, as `row.merge({ label: row.key("label").default("none") })` does. Every row is merged with two more, over rows an earlier `slice()` cut, or where a query nested in the second `map()` reads the field, which would otherwise take the server over twice the memory. Without a `slice()` or an `nth()` with constant bounds after the sort, every row is merged, up to three times.
- A page sorted by what a nested query answers runs that query up to 9 times per row for a count, and up to 16 times for a list. Where a second `map()` lays a default over a number, a boolean or a date the query answers, as in `row.merge({ orders: row.key("orders").default(0) })`, the query runs once per row, and a temporary table holds the answers while the page is sorted. A text, a list or a document is not held there, since the server would keep it for every row.
- A `distinct()`, a `group()` and `eq()` of two documents read each number nested in a document as MySQL does. Where every number has at most 15 digits and no exponent, one regular expression respells them, about 30 to 45 ms per 400 KB document. Otherwise the document is read one number at a time, about 160 to 200 ms per 400 KB document of 40,000 to 70,000 numbers. A document holding over a million backslashes, or read one number at a time and longer than a seventh of `max_allowed_packet`, is compared by its compact text with each number as written, since MariaDB answers NULL for a longer rewrite.

Declare an index on a nested path that a filter, sort or join reads, and the read goes through its key column on both engines.
