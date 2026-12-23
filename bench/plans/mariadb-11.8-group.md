# MariaDB 11.8: Count of the books of each category

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>group:category:field:bare</code>: declared index not used</summary>

```sql
SELECT JSON_OBJECT('category', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t0`.`category`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'books', JSON_EXTRACT(CONVERT(IF(CAST(COUNT((CASE WHEN (`t0`.`category` <=> `t0`.`category`) THEN 1 END)) AS DOUBLE) = 0 AND ATAN2(CAST(COUNT((CASE WHEN (`t0`.`category` <=> `t0`.`category`) THEN 1 END)) AS DOUBLE), -1) < 0, '-0', CAST(COUNT((CASE WHEN (`t0`.`category` <=> `t0`.`category`) THEN 1 END)) AS DOUBLE)) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$')) AS `value` FROM `nested-bench__books_bare` AS `t0` WHERE (`t0`.`_instance` = 'bench') GROUP BY `t0`.`category`
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | ALL | PRIMARY | NULL | NULL | 96434 | 100 | Using where; Using temporary; Using filesort

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | SIMPLE | t0 | ALL | PRIMARY | NULL | NULL | NULL | 96434 | 100100.00 | 100 | 99.9 | Using where; Using temporary; Using filesort
```

</details>

<details><summary><code>group:category:mapped:bare</code>: declared index not used</summary>

```sql
SELECT JSON_OBJECT('category', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`c0`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'books', JSON_EXTRACT(CONVERT(IF(CAST(COUNT((CASE WHEN (`t1`.`c0` <=> `t1`.`c0`) THEN 1 END)) AS DOUBLE) = 0 AND ATAN2(CAST(COUNT((CASE WHEN (`t1`.`c0` <=> `t1`.`c0`) THEN 1 END)) AS DOUBLE), -1) < 0, '-0', CAST(COUNT((CASE WHEN (`t1`.`c0` <=> `t1`.`c0`) THEN 1 END)) AS DOUBLE)) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$')) AS `value` FROM (SELECT `t0`.`category` AS `c0`, (CASE WHEN (JSON_TYPE(JSON_EXTRACT(`t0`.`title`, '$."fr"')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(`t0`.`title`, '$."fr"')) AS CHAR) END) AS `c1` FROM `nested-bench__books_bare` AS `t0` WHERE (`t0`.`_instance` = 'bench')) AS `t1` GROUP BY `t1`.`c0`
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | ALL | PRIMARY | NULL | NULL | 96434 | 100 | Using where; Using temporary; Using filesort

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | SIMPLE | t0 | ALL | PRIMARY | NULL | NULL | NULL | 96434 | 100100.00 | 100 | 99.9 | Using where; Using temporary; Using filesort
```

</details>

<details><summary><code>group:half:filtered:bare</code>: declared index not used</summary>

```sql
SELECT JSON_OBJECT('category', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t0`.`category`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'books', JSON_EXTRACT(CONVERT(IF(CAST(COUNT(CASE WHEN ((`t0`.`_id` < 'book-050000')) THEN (CASE WHEN (`t0`.`category` <=> `t0`.`category`) THEN 1 END) END) AS DOUBLE) = 0 AND ATAN2(CAST(COUNT(CASE WHEN ((`t0`.`_id` < 'book-050000')) THEN (CASE WHEN (`t0`.`category` <=> `t0`.`category`) THEN 1 END) END) AS DOUBLE), -1) < 0, '-0', CAST(COUNT(CASE WHEN ((`t0`.`_id` < 'book-050000')) THEN (CASE WHEN (`t0`.`category` <=> `t0`.`category`) THEN 1 END) END) AS DOUBLE)) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$')) AS `value` FROM `nested-bench__books_bare` AS `t0` WHERE (`t0`.`_instance` = 'bench') GROUP BY `t0`.`category`
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | ALL | PRIMARY | NULL | NULL | 96434 | 100 | Using where; Using temporary; Using filesort

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | SIMPLE | t0 | ALL | PRIMARY | NULL | NULL | NULL | 96434 | 100100.00 | 100 | 99.9 | Using where; Using temporary; Using filesort
```

</details>
