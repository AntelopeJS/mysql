# MariaDB 12.3: The rows of one small instance, read across instances

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>instance:small:filter:bare</code>: declared index not used</summary>

```sql
SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`category`, `t0`.`title`, `t0`.`_extra` FROM `nested-bench__books_bare` AS `t0` WHERE ((`t0`.`_instance` > '' AND `t0`.`_instance` = 'small' AND (NULLIF(`t0`.`_instance`, '') = 'small')))
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | ref | PRIMARY | PRIMARY | 514 | 100 | 100 | Using where

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | SIMPLE | t0 | ref | PRIMARY | PRIMARY | 514 | const | 100 | 100.00 | 100 | 100 | Using where
```

</details>

<details><summary><code>instance:small:getAll:bare</code>: declared index not used</summary>

```sql
SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`category`, `t0`.`title`, `t0`.`_extra` FROM `nested-bench__books_bare` AS `t0` WHERE (`t0`.`_instance` > '' AND `t0`.`_instance` IN ('', 'small') AND NULLIF(`t0`.`_instance`, '') IN ('', 'small'))
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | range | PRIMARY | PRIMARY | 514 | 100 | 100 | Using where

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | SIMPLE | t0 | range | PRIMARY | PRIMARY | 514 | NULL | 100 | 100.00 | 100 | 100 | Using where
```

</details>
