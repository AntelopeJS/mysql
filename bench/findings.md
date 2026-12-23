## Findings

**No query passes the bench's threshold for slower: every round here slower than every round of the package it replaces.** The run compares 37 queries on PostgreSQL 18 against `@antelopejs/postgres` 0.4.12, and on MySQL 8.4 and 9.7 and MariaDB 11.8 and 12.3 against `@antelopejs/mysql` 0.2.14. The packages refuse a 38th, a `filter` on the rows of a group. A group of a mapped record takes 0.03× to 0.09× of its time before, and PostgreSQL's reads by `_instance` 0.09× to 0.11×. Every answer was right in every round.

**PostgreSQL's quiet feed is the exception.** Its rounds overlap, so the threshold does not count it, but it took 1.12× in this run and was the slower one in each of the five pairs of runs. Two changes came after the run, and the feed now takes 0.97× to 1.00× in runs of its own (section 1). Three queries on MariaDB were slower in each pair too, by 1% to 3%. Over 185 comparisons, chance alone gives about six such queries, and 25 were faster in each pair.

A declared index serves every read it can: 0.9 to 1.8 ms on PostgreSQL and MySQL, 1.0 to 3.3 ms on MariaDB. Without one, MySQL takes 2.1× to 12× PostgreSQL's time on 17 of 24 queries, and MariaDB 2.1× to 70× on 19 or 20 of them. Sections 2 to 6 say why.

### 1. PostgreSQL's quiet feed had two causes

**The poll held a test it did not need.** A feed with no filter delivers every event, but its poll still tested both rows of each one, six times in the statement. PostgreSQL parses and plans that statement again for every poll. Replayed in turn on one server, the poll takes 1.39 to 1.48 ms without the test and 1.69 to 1.72 with it, and that of 0.4.12 takes 1.60 to 1.79.

**A new connection gave its memory back after each statement.** On the Debian image of PostgreSQL, a feed that had waited 12 seconds cost 98 page faults an event, against 0.1 on 0.4.12. glibc gives the memory above 128 KB back to the kernel after each statement, until the process has once freed a larger block. `pg` closes a connection after 10 idle seconds, and the process behind the new one had never freed such a block. Each connection now allocates and frees 1 MB as it opens, and an event costs 0.1 page faults. The Alpine image, which the bench uses, is built on musl. There this change has no effect, and both modules cost 172 to 200 page faults an event.

The table gives the median time from a write to its event, on 0.4.12 and here. Each run had a process of its own, and began with 6,000 writes of another instance and a pause of 12 seconds:

| Image, and 12 runs of each module | the 20 events after the pause | the 1,500 events after those |
| --------------------------------- | ----------------------------: | ---------------------------: |
| `postgres:18-alpine`              |        3.61 → 3.54 ms (0.98×) |       3.00 → 2.96 ms (0.99×) |
| `postgres:18`, on Debian          |        2.87 → 2.87 ms (1.00×) |       2.36 → 2.28 ms (0.97×) |

PostgreSQL spends 3% to 8% less CPU on an event than with 0.4.12. The Node.js process spends 5% to 8% more, which is 32 to 53 µs.

### 2. Reads by `_instance` and the plans that differ

Four plans differ from those of the packages replaced, all on PostgreSQL. The two reads across instances use the primary key, which leads with `_instance`, where they read the whole table before. Each poll of a feed also reads one row of the change log through its primary key. That row disappears when PostgreSQL empties the log after a crash, which is how a feed knows that it lost events.

### 3. An unindexed filter pays for one JSON read per row

A nested read compared with a string tests the text of `JSON_VALUE` first, and reads the kind of the value only where the text matches. One such read is most of the filter. PostgreSQL reads `jsonb` faster than MySQL reads its JSON: 29.8 against 65.5 ms for `title.fr` on MySQL 8.4.

MariaDB stores JSON as text, so a read costs more the longer the document is. One `JSON_EXTRACT` of a path per row, over 100,000 rows, on servers seeded by SQL for this measure on 2026-11-12:

| document, key at its front | MariaDB 11.8 | MariaDB 12.3 | MySQL 8.4 |
| -------------------------- | -----------: | -----------: | --------: |
| 43 bytes                   |      25.7 ms |      26.7 ms |   10.7 ms |
| 443 bytes                  |      88.7 ms |      88.1 ms |   11.2 ms |
| 6,843 bytes                |     1,070 ms |     1,052 ms |   11.1 ms |

The decorators' read falls back from `fr` to `en`. MariaDB tests each of the two texts, so that filter takes 186 ms where the plain one takes 110.

### 4. Sorts

PostgreSQL sorts in three processes, and MySQL and MariaDB in one. No engine has an index for an `orderBy` after a `map`.

MariaDB sorts a value of no declared type by a key that reads the document once per term of MySQL's order of JSON values. That is why the `_internal` path takes 942 ms and `title.fr` 170 ms.

### 5. Joins and lookups without an index

- **`joinInner`.** PostgreSQL and MySQL hash join, so each reads the books once. MariaDB plans no hash join at its default `join_cache_level`. The module computes the key once per book in a derived table there, and the join still takes 6× to 13× PostgreSQL's time.
- **`lookup`.** It answers the first match of each row, through one read of the other table per row. For the 20 reviews of the page, that is up to 20 scans on every engine. PostgreSQL's hash join answers the same question in 60.3 ms, which is why its own `lookup` stands at 514.

### 6. PostgreSQL without the declared index

PostgreSQL uses `internalTitleFr` for `orderBy` and not for the `keys` and `decorators` filters, before and after alike. Its index holds the value as JSON, and the filter compares the text read out of it. MySQL and MariaDB answer both filters from the index, in 1 ms.
