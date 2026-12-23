# 8.4: The rows of one small instance, read across instances

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>instance:small:filter:bare</code>: declared index not used</summary>

```sql
SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`category`, `t0`.`title`, `t0`.`_extra` FROM `nested-bench__books_bare` AS `t0` WHERE ((`t0`.`_instance` > '' AND `t0`.`_instance` = 'small' AND (NULLIF(`t0`.`_instance`, '') = 'small')))
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | ref | PRIMARY | PRIMARY | 514 | 100 | 100 | Using where

EXPLAIN ANALYZE
-> Filter: (nullif(t0._instance,'') = 'small')  (cost=10.3 rows=100) (actual time=0.00795..0.0676 rows=100 loops=1)
    -> Index lookup on t0 using PRIMARY (_instance='small')  (cost=10.3 rows=100) (actual time=0.00683..0.0557 rows=100 loops=1)

```

</details>

<details><summary><code>instance:small:getAll:bare</code>: declared index not used</summary>

```sql
SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`category`, `t0`.`title`, `t0`.`_extra` FROM `nested-bench__books_bare` AS `t0` WHERE (`t0`.`_instance` > '' AND `t0`.`_instance` IN ('', 'small') AND NULLIF(`t0`.`_instance`, '') IN ('', 'small'))
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | range | PRIMARY | PRIMARY | 514 | 100 | 100 | Using where

EXPLAIN ANALYZE
-> Filter: ((t0._instance > '') and (t0._instance in ('','small')) and (nullif(t0._instance,'') in ('','small')))  (cost=20.3 rows=100) (actual time=0.0107..0.0…
    -> Index range scan on t0 using PRIMARY over (_instance = 'small')  (cost=20.3 rows=100) (actual time=0.00819..0.0531 rows=100 loops=1)

```

</details>
