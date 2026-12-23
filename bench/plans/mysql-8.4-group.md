# 8.4: Count of the books of each category

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>group:category:field:bare</code>: declared index not used</summary>

```sql
SELECT JSON_OBJECT('category', CAST(JSON_QUOTE(MIN(`t0`.`category`)) AS JSON), 'books', CAST(CAST(COUNT((CASE WHEN (`t0`.`category` <=> `t0`.`category`) THEN 1 END)) AS DOUBLE) AS JSON)) AS `value` FROM `nested-bench__books_bare` AS `t0` WHERE (`t0`.`_instance` = 'bench') GROUP BY `t0`.`category`
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | ref | PRIMARY | PRIMARY | 514 | 48150 | 100 | Using temporary

EXPLAIN ANALYZE
-> Table scan on <temporary>  (actual time=92.3..92.3 rows=40 loops=1)
    -> Aggregate using temporary table  (actual time=92.3..92.3 rows=40 loops=1)
        -> Index lookup on t0 using PRIMARY (_instance='bench')  (cost=4825 rows=48150) (actual time=0.00749..41.3 rows=100000 loops=1)

```

</details>

<details><summary><code>group:category:mapped:bare</code>: declared index not used</summary>

```sql
SELECT JSON_OBJECT('category', CAST(JSON_QUOTE(MIN(`t1`.`c0`)) AS JSON), 'books', CAST(CAST(COUNT((CASE WHEN (`t1`.`c0` <=> `t1`.`c0`) THEN 1 END)) AS DOUBLE) AS JSON)) AS `value` FROM (SELECT `t0`.`category` AS `c0`, (CASE WHEN (JSON_TYPE(JSON_EXTRACT(`t0`.`title`, '$."fr"')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(`t0`.`title`, '$."fr"')) AS CHAR) END) AS `c1` FROM `nested-bench__books_bare` AS `t0` WHERE (`t0`.`_instance` = 'bench')) AS `t1` GROUP BY `t1`.`c0`
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | ref | PRIMARY | PRIMARY | 514 | 48150 | 100 | Using temporary

EXPLAIN ANALYZE
-> Table scan on <temporary>  (actual time=97.5..97.5 rows=40 loops=1)
    -> Aggregate using temporary table  (actual time=97.5..97.5 rows=40 loops=1)
        -> Index lookup on t0 using PRIMARY (_instance='bench')  (cost=4825 rows=48150) (actual time=0.0063..44.1 rows=100000 loops=1)

```

</details>

<details><summary><code>group:half:filtered:bare</code>: declared index not used</summary>

```sql
SELECT JSON_OBJECT('category', CAST(JSON_QUOTE(MIN(`t0`.`category`)) AS JSON), 'books', CAST(CAST(COUNT(CASE WHEN ((`t0`.`_id` < 'book-050000')) THEN (CASE WHEN (`t0`.`category` <=> `t0`.`category`) THEN 1 END) END) AS DOUBLE) AS JSON)) AS `value` FROM `nested-bench__books_bare` AS `t0` WHERE (`t0`.`_instance` = 'bench') GROUP BY `t0`.`category`
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | ref | PRIMARY | PRIMARY | 514 | 48150 | 100 | Using temporary

EXPLAIN ANALYZE
-> Table scan on <temporary>  (actual time=92.2..92.3 rows=40 loops=1)
    -> Aggregate using temporary table  (actual time=92.2..92.2 rows=40 loops=1)
        -> Index lookup on t0 using PRIMARY (_instance='bench')  (cost=4825 rows=48150) (actual time=0.00751..42.3 rows=100000 loops=1)

```

</details>
