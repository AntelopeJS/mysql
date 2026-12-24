## Findings

**No query passes the bench's threshold for slower: every round here slower than every round of the package it replaces.** The run compares 37 queries on PostgreSQL 18 against `@antelopejs/postgres` 0.4.12, and on MySQL 8.4 and 9.7 and MariaDB 11.8 and 12.3 against `@antelopejs/mysql` 0.2.14. The packages refuse a 38th, a `filter` on the rows of a group. A group of a mapped record takes 0.03× to 0.10× of its time before, and PostgreSQL's reads by `_instance` 0.10×. Every answer was right in every round.

**Three queries were the slower one in each of the five pairs of runs**, though their rounds overlap: PostgreSQL's `getAll` by indexed titles (1.05 → 1.15 ms), and on MariaDB 11.8 the unindexed `title.fr` filter (1.10×) and join (1.03×). Over 185 comparisons, chance alone gives about six such queries, and 21 were faster in each pair.

A declared index serves every read it can: 0.9 to 1.9 ms on PostgreSQL and MySQL, 1.1 to 2.9 ms on MariaDB, 0.1 to 0.8 ms on SQLite. Without one, MySQL takes 2.2× to 12× PostgreSQL's time on 16 or 17 of 24 queries, and MariaDB 2.4× to 65× on 18 of them. Sections 2 to 6 say why. Section 7 compares SQLite with PostgreSQL, and section 8 SQL Server.

### 1. Why a PostgreSQL connection allocates 1 MB as it opens

On the Debian image of PostgreSQL, a feed that had waited 12 seconds would cost 98 page faults an event, against 0.1 on 0.4.12. glibc gives the memory above 128 KB back to the kernel after each statement, until the process has once freed a larger block. `pg` closes a connection after 10 idle seconds, and the process behind the new one has never freed such a block. So each connection allocates and frees 1 MB as it opens, and an event costs 0.1 page faults. The Alpine image, which the bench uses, is built on musl. There the block has no effect, and both modules cost 172 to 200 page faults an event.

The table gives the median time from a write to its event, on 0.4.12 and here. Each run had a process of its own, and began with 6,000 writes of another instance and a pause of 12 seconds:

| Image, and 12 runs of each module | the 20 events after the pause | the 1,500 events after those |
| --------------------------------- | ----------------------------: | ---------------------------: |
| `postgres:18-alpine`              |        3.61 → 3.54 ms (0.98×) |       3.00 → 2.96 ms (0.99×) |
| `postgres:18`, on Debian          |        2.87 → 2.87 ms (1.00×) |       2.36 → 2.28 ms (0.97×) |

PostgreSQL spends 3% to 8% less CPU on an event than with 0.4.12. The Node.js process spends 5% to 8% more, which is 32 to 53 µs.

### 2. Reads by `_instance` and the plans that differ

Eight plans differ from those of the packages replaced. On PostgreSQL, the two reads across instances use the primary key, which leads with `_instance`, where they read the whole table before. On MySQL, the poll of a feed with no filter no longer tests each event, so it builds six fewer derived tables. On PostgreSQL, each poll of a feed also reads one row of the change log through its primary key. That row disappears when PostgreSQL empties the log after a crash, which is how a feed knows that it lost events.

### 3. An unindexed filter pays for one JSON read per row

A nested read compared with a string tests the text of `JSON_VALUE` first, and reads the kind of the value only where the text matches. One such read is most of the filter. PostgreSQL reads `jsonb` faster than MySQL reads its JSON: 29.2 against 67.7 ms for `title.fr` on MySQL 8.4.

MariaDB stores JSON as text, so a read costs more the longer the document is. One `JSON_EXTRACT` of a path per row, over 100,000 rows, on servers seeded by SQL for this measure on 2026-11-12:

| document, key at its front | MariaDB 11.8 | MariaDB 12.3 | MySQL 8.4 |
| -------------------------- | -----------: | -----------: | --------: |
| 43 bytes                   |      25.7 ms |      26.7 ms |   10.7 ms |
| 443 bytes                  |      88.7 ms |      88.1 ms |   11.2 ms |
| 6,843 bytes                |     1,070 ms |     1,052 ms |   11.1 ms |

The decorators' read falls back from `fr` to `en`. MariaDB tests each of the two texts, so that filter takes 190 to 203 ms where the plain one takes 114.

### 4. Sorts

PostgreSQL sorts in three processes, and MySQL and MariaDB in one. No engine has an index for an `orderBy` after a `map`.

MariaDB sorts a value of no declared type by a key that reads the document once per term of MySQL's order of JSON values. That is why the `_internal` path takes 975 to 984 ms and `title.fr` 176 to 180 ms.

### 5. Joins and lookups without an index

- **`joinInner`.** PostgreSQL and MySQL hash join, so each reads the books once. MariaDB plans no hash join at its default `join_cache_level`. The module computes the key once per book in a derived table there, and the join still takes 6× to 11× PostgreSQL's time.
- **`lookup`.** It answers the first match of each row, through one read of the other table per row. For the 20 reviews of the page, that is up to 20 scans on every engine. PostgreSQL's hash join answers the same question in 62.8 ms, against 535 for its own `lookup`.

### 6. PostgreSQL without the declared index

PostgreSQL uses `internalTitleFr` for `orderBy` and not for the `keys` and `decorators` filters, before and after alike. Its index holds the value as JSON, and the filter compares the text read out of it. MySQL and MariaDB answer both filters from the index, in 1 ms.

### 7. SQLite beside PostgreSQL

SQLite uses an index wherever PostgreSQL does. It reads a whole instance through its primary key, where PostgreSQL scans the table.

**The tables of this report show SQLite before its last change.** A filter on an undeclared field now reads the text of the value first, as on MySQL, and the kind only where the text matches. The figures below come from a later run of SQLite and PostgreSQL alone, on 100,000 rows in five rounds. It measured PostgreSQL with its parallel workers and without them. Two of 38 queries take more than twice PostgreSQL's time:

| Query, without an index                    |  SQLite | PostgreSQL | without workers | SQLite ÷ PostgreSQL | rounds         |
| ------------------------------------------ | ------: | ---------: | --------------: | ------------------: | -------------- |
| `orderBy("_internal.data.title.fr")`       | 98.8 ms |    40.9 ms |         89.0 ms |               2.42× | 2.04× to 2.63× |
| `filter(key("_internal")…key("fr").eq(v))` | 75.7 ms |    37.2 ms |         82.7 ms |               2.03× | 1.85× to 2.30× |

PostgreSQL shares each of these scans among three processes. SQLite runs a statement on one thread, and parses the JSON text of each row. Against PostgreSQL without workers, the two take 1.11× and 0.92×.

Three more queries stand just under 2×, with rounds on both sides of it: the same filter on the table that declares the indexes (1.97×), and the counts by category (1.98×) and by category over half the rows (1.94×).

### 8. SQL Server beside PostgreSQL

The tables of this report do not hold SQL Server. The figures below come from a later run of SQL Server 2022 and PostgreSQL 18 alone, for pull request #202, on 100,000 rows in five rounds. Every answer was right in every round.

SQL Server finds rows through an index wherever PostgreSQL does. **Twelve of 38 queries take more than twice PostgreSQL's time, and all twelve read every row:**

| Query                                                            |    PostgreSQL |    SQL Server | SQL Server ÷ PostgreSQL | rounds        |
| ---------------------------------------------------------------- | ------------: | ------------: | ----------------------: | ------------- |
| `orderBy("_internal.data.title.fr")`                             |       42.6 ms |        386 ms |                    9.1× | 8.0× to 13.6× |
| `orderBy("title.fr")`                                            |       47.4 ms |        200 ms |                    4.2× | 4.0× to 5.1×  |
| `joinInner(books, key("_internal")…key("fr").eq(review.key))`    |       92.2 ms |        357 ms |                    3.9× | 3.2× to 5.1×  |
| `joinInner(books, unlockrequest(…, "title", fr).eq(review.key))` |        109 ms |        339 ms |                    3.1× | 2.8× to 4.1×  |
| `group("category", rows.filter(key("_id").lt(v)).count())`       |       19.5 ms |       45.6 ms |                    2.3× | 1.9× to 4.2×  |
| `group("category", count)`                                       |       18.0 ms |       41.0 ms |                    2.3× | 1.9× to 3.2×  |
| `filter(key("_internal")…key("fr").eq(v))`                       |       40.6 ms |       91.6 ms |                    2.3× | 2.0× to 2.9×  |
| `joinInner(books, key("title").key("fr").eq(review.key))`        |       64.4 ms |        137 ms |                    2.1× | 1.9× to 2.5×  |
| Four sorts after a `map`, which no index serves                  | 186 to 203 ms | 388 to 419 ms |            2.0× to 2.1× | 1.8× to 3.7×  |

PostgreSQL finds a key of `jsonb` by its offset. SQL Server parses the JSON text of each row with `OPENJSON`, on up to four threads. A group's key is an `nvarchar(max)` there: over a text of at most 4,000 characters, the same count takes 30.5 ms instead of 45.0.

Four small queries come near 2×: an indexed `joinInner` (2.00 against 3.88 ms), the `getAll` of a small instance (1.56 against 3.01), an update of one row (1.34 against 2.29), and an insert of 100 rows with their delete (6.34 against 9.64). An empty statement already takes 0.70 ms on SQL Server and 0.27 on PostgreSQL.
