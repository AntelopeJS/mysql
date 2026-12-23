# MariaDB 12.3: From a write to its event

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>feed:own:changes:bare</code>: declared index not used</summary>

```sql
UPDATE /*+ NO_MERGE(`t1`) */ `nested-bench__notes` AS `w0` JOIN (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`label`, `t0`.`_extra` FROM `nested-bench__notes` AS `t0` WHERE (`t0`.`_instance` = 'small') AND (`t0`.`_id` = 'note-000000') FOR UPDATE) AS `t1` ON `w0`.`_instance` = `t1`.`_instance` AND `w0`.`_id` = `t1`.`_id` SET `w0`.`label` = 'write 1797987303815 4' WHERE (NOT (`w0`.`label` <=> 'write 1797987303815 4'))
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | system | NULL | NULL | NULL | 1 | 100 |
1 | PRIMARY | w0 | const | PRIMARY | PRIMARY | 2564 | 1 | 100 |
2 | DERIVED | t0 | const | PRIMARY | PRIMARY | 2564 | 1 | 100 |
```

```sql
SELECT CONCAT_WS(':', `epoch`, (SELECT LEFT(SHA2(CONCAT_WS(':', TABLE_COMMENT, UNIX_TIMESTAMP(CREATE_TIME)), 256), 36) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '__antelope_changes'), (SELECT b.`inst` FROM `__antelope_changes` AS b WHERE b.`seq` = 0)) AS epoch, `next_seq` - 1 AS frontier, EXISTS (SELECT 1 FROM `__antelope_changes` WHERE `seq` IS NULL) AS pending FROM `__antelope_change_clock` WHERE `id` = 1
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | __antelope_change_clock | const | PRIMARY | PRIMARY | 1 | 1 | 100 |
4 | SUBQUERY | __antelope_changes | ref | seq | seq | 9 | 1 | 100 | Using where; Using index
3 | SUBQUERY | b | const | seq | seq | 9 | 1 | 100 |
2 | SUBQUERY | TABLES | ALL | NULL | TABLE_SCHEMA,TABLE_NAME | NULL | NULL | NULL | Using where; Open_full_table; Scanned 0 databases

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | PRIMARY | __antelope_change_clock | const | PRIMARY | PRIMARY | 1 | const | 1 | NULL | 100 | NULL |
4 | SUBQUERY | __antelope_changes | ref | seq | seq | 9 | const | 1 | 0.00 | 100 | 100 | Using where; Using index
3 | SUBQUERY | b | const | seq | seq | 9 | const | 1 | NULL | 100 | NULL |
2 | SUBQUERY | TABLES | ALL | NULL | TABLE_SCHEMA,TABLE_NAME | NULL | NULL | NULL | 1.00 | NULL | 100 | Using where; Open_full_table; Scanned 0 databases
```

```sql
SELECT c.epoch AS epoch, c.frontier AS frontier, c.high_water AS high_water, e.seq AS seq, e.op AS op, e.old_side AS old_side, e.new_side AS new_side FROM (SELECT CONCAT_WS(':', k.`epoch`, (SELECT LEFT(SHA2(CONCAT_WS(':', TABLE_COMMENT, UNIX_TIMESTAMP(CREATE_TIME)), 256), 36) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '__antelope_changes'), (SELECT b.`inst` FROM `__antelope_changes` AS b WHERE b.`seq` = 0)) AS epoch, k.`next_seq` - 1 AS frontier, (SELECT r.`high_water` FROM `__antelope_change_reaped` AS r WHERE r.`tbl` = 'nested-bench__notes') AS high_water FROM `__antelope_change_clock` AS k WHERE k.`id` = 1) AS c LEFT JOIN (SELECT `ev`.`seq` AS seq, `ev`.`op` AS op, CASE WHEN (COALESCE(CASE WHEN `ev`.`old_row` IS NOT NULL THEN (SELECT TRUE AS `value` FROM JSON_TABLE(JSON_ARRAY(`ev`.`old_row`), '$' COLUMNS (`value` JSON PATH '$[0]')) AS `s`) END, FALSE) OR COALESCE(CASE WHEN `ev`.`new_row` IS NOT NULL THEN (SELECT TRUE AS `value` FROM JSON_TABLE(JSON_ARRAY(`ev`.`new_row`), '$' COLUMNS (`value` JSON PATH '$[0]')) AS `s`) END, FALSE)) THEN CASE WHEN `ev`.`old_row` IS NOT NULL THEN (SELECT CONCAT('{', '"doc":', COALESCE(CAST(JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', JSON_EXTRACT(CONVERT(JSON_QUOTE((CASE WHEN (JSON_TYPE(JSON_EXTRACT(JSON_EXTRACT(CONVERT(`s`.`value` USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), '$."_id"')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(JSON_EXTRACT(CONVE …(10393 chars)
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | k | const | PRIMARY | PRIMARY | 1 | 1 | 100 | Using temporary; Using filesort
1 | PRIMARY | <derived6> | ALL | NULL | NULL | NULL | 256 | 100 | Using where
6 | DERIVED | ev | range | seq,tbl_seq | seq | 9 | 6014 | 100 | Using index condition; Using where
15 | SUBQUERY | f | const | PRIMARY | PRIMARY | 1 | 1 | 100 |
13 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table
14 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table
12 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table
11 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table
9 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table
10 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table
8 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table
7 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table
5 | SUBQUERY | NULL | NULL | NULL | NULL | NULL | NULL | NULL | no matching row in const table
4 | SUBQUERY | b | const | seq | seq | 9 | 1 | 100 |
3 | SUBQUERY | TABLES | ALL | NULL | TABLE_SCHEMA,TABLE_NAME | NULL | NULL | NULL | Using where; Open_full_table; Scanned 0 databases

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | PRIMARY | k | const | PRIMARY | PRIMARY | 1 | const | 1 | NULL | 100 | NULL | Using temporary; Using filesort
1 | PRIMARY | <derived6> | ALL | NULL | NULL | NULL | NULL | 256 | 14.00 | 100 | 100 | Using where
6 | DERIVED | ev | range | seq,tbl_seq | seq | 9 | NULL | 6014 | 6014.00 | 100 | 0.23 | Using index condition; Using where
15 | SUBQUERY | f | const | PRIMARY | PRIMARY | 1 | const | 1 | NULL | 100 | NULL |
13 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | NULL | 40 | 1.00 | 100 | 100 | Table function: json_table
14 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | NULL | 40 | 1.00 | 100 | 100 | Table function: json_table
12 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | NULL | 40 | NULL | 100 | NULL | Table function: json_table
11 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | NULL | 40 | 1.00 | 100 | 100 | Table function: json_table
9 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | NULL | 40 | 1.00 | 100 | 100 | Table function: json_table
10 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | NULL | 40 | 1.00 | 100 | 100 | Table function: json_table
8 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | NULL | 40 | NULL | 100 | NULL | Table function: json_table
7 | DEPENDENT SUBQUERY | s | ALL | NULL | NULL | NULL | NULL | 40 | 1.00 | 100 | 100 | Table function: json_table
5 | SUBQUERY | NULL | NULL | NULL | NULL | NULL | NULL | NULL | NULL | NULL | NULL | no matching row in const table
4 | SUBQUERY | b | const | seq | seq | 9 | const | 1 | NULL | 100 | NULL |
3 | SUBQUERY | TABLES | ALL | NULL | TABLE_SCHEMA,TABLE_NAME | NULL | NULL | NULL | 1.00 | NULL | 100 | Using where; Open_full_table; Scanned 0 databases
```

```sql
SELECT `next_seq` AS next_seq, `epoch` AS epoch FROM `__antelope_change_clock` WHERE `id` = 1 FOR UPDATE SKIP LOCKED
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_change_clock | const | PRIMARY | PRIMARY | 1 | 1 | 100 |

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | SIMPLE | __antelope_change_clock | const | PRIMARY | PRIMARY | 1 | const | 1 | NULL | 100 | NULL |
```

```sql
SELECT `id` AS id FROM `__antelope_changes` WHERE `seq` IS NULL ORDER BY `id` LIMIT 10000
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_changes | ref | seq | seq | 9 | 1 | 100 | Using where; Using index; Using filesort

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | SIMPLE | __antelope_changes | ref | seq | seq | 9 | const | 1 | 0.00 | 100 | 100 | Using where; Using index; Using filesort
```

```sql
UPDATE `__antelope_changes` AS c JOIN JSON_TABLE('[\"6014\"]', '$[*]' COLUMNS (n FOR ORDINALITY, id BIGINT UNSIGNED PATH '$')) AS v ON c.`id` = v.id SET c.`seq` = CAST('6009' AS UNSIGNED) + v.n - 1, c.`sequenced_at` = UTC_TIMESTAMP(6) WHERE c.`id` IN (CAST('6014' AS UNSIGNED))
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | c | const | PRIMARY | PRIMARY | 8 | 1 | 100 |
1 | SIMPLE | v | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table; Using where
```

```sql
UPDATE `__antelope_change_clock` SET `next_seq` = `next_seq` + 1 WHERE `id` = 1
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_change_clock | range | PRIMARY | PRIMARY | 1 | 1 | 100 | Using where
```

```sql
SELECT DISTINCT `tbl` AS tbl FROM `__antelope_changes` WHERE `seq` > CAST('6008' AS UNSIGNED)
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_changes | index | seq | tbl_seq | 267 | 11836 | 50.81 | Using where; Using index

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | SIMPLE | __antelope_changes | index | seq | tbl_seq | 267 | NULL | 11836 | 12023.00 | 50.81 | 50.02 | Using where; Using index
```

</details>
