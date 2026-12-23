# 9.7: From a write to its event

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>feed:own:changes:bare</code>: declared index not used</summary>

```sql
UPDATE /*+ NO_MERGE(`t1`) */ `nested-bench__notes` AS `w0` JOIN (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`label`, `t0`.`_extra` FROM `nested-bench__notes` AS `t0` WHERE (`t0`.`_instance` = 'small') AND (`t0`.`_id` = 'note-000000') FOR UPDATE) AS `t1` ON `w0`.`_instance` = `t1`.`_instance` AND `w0`.`_id` = `t1`.`_id` SET `w0`.`label` = 'write 1797986776506 4' WHERE (NOT (`w0`.`label` <=> 'write 1797986776506 4'))
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | system | NULL | NULL | NULL | 1 | 100 | NULL
1 | UPDATE | w0 | const | PRIMARY | PRIMARY | 2564 | 1 | 100 | NULL
2 | DERIVED | t0 | const | PRIMARY | PRIMARY | 2564 | 1 | 100 | NULL
```

```sql
SELECT CONCAT_WS(':', `epoch`, (SELECT LEFT(SHA2(CONCAT_WS(':', TABLE_COMMENT, UNIX_TIMESTAMP(CREATE_TIME)), 256), 36) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '__antelope_changes'), (SELECT b.`inst` FROM `__antelope_changes` AS b WHERE b.`seq` = 0)) AS epoch, `next_seq` - 1 AS frontier, EXISTS (SELECT 1 FROM `__antelope_changes` WHERE `seq` IS NULL) AS pending FROM `__antelope_change_clock` WHERE `id` = 1
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | __antelope_change_clock | const | PRIMARY | PRIMARY | 1 | 1 | 100 | NULL
4 | SUBQUERY | __antelope_changes | ref | seq,tbl_seq | seq | 9 | 1 | 100 | Using where; Using index
3 | SUBQUERY | b | const | seq | seq | 9 | 1 | 100 | NULL
2 | SUBQUERY | cat | index | PRIMARY | name | 194 | 1 | 100 | Using index
2 | SUBQUERY | sch | eq_ref | PRIMARY,catalog_id | catalog_id | 202 | 1 | 100 | Using index
2 | SUBQUERY | tbl | eq_ref | schema_id | schema_id | 202 | 1 | 100 | Using where
2 | SUBQUERY | col | eq_ref | PRIMARY | PRIMARY | 8 | 1 | 100 | Using index
2 | SUBQUERY | ts | eq_ref | PRIMARY | PRIMARY | 8 | 1 | 100 | Using index
2 | SUBQUERY | stat | const | PRIMARY | PRIMARY | 388 | 1 | 100 | Using index

EXPLAIN ANALYZE
-> Rows fetched before execution  (cost=0..0 rows=1) (actual time=348e-6..406e-6 rows=1 loops=1)
-> Select #2 (subquery in projection; run only once)
    -> Nested loop left join  (cost=2.49 rows=1) (actual time=0.0435..0.0461 rows=1 loops=1)
        -> Nested loop left join  (cost=2.14 rows=1) (actual time=0.0369..0.0393 rows=1 loops=1)
            -> Nested loop left join  (cost=1.79 rows=1) (actual time=0.0355..0.0378 rows=1 loops=1)
                -> Nested loop inner join  (cost=1.44 rows=1) (actual time=0.0306..0.0326 rows=1 loops=1)
                    -> Nested loop inner join  (cost=0.7 rows=1) (actual time=0.0113..0.013 rows=1 loops=1)
                        -> Covering index scan on cat using name  (cost=0.35 rows=1) (actual time=0.00426..0.00559 rows=1 loops=1)
                        -> Single-row covering index lookup on sch using catalog_id (catalog_id = cat.id, name = database())  (cost=0.35 rows=1) (actual time=0.…
                    -> Filter: ((0 <> can_access_table(sch.`name`,tbl.`name`)) and (0 <> is_visible_dd_object(tbl.hidden)))  (cost=0.741 rows=1) (actual time=0.…
                        -> Single-row index lookup on tbl using schema_id (schema_id = sch.id, name = '__antelope_changes')  (cost=0.741 rows=1) (actual time=0.…
                -> Single-row covering index lookup on col using PRIMARY (id = tbl.collation_id)  (cost=0.35 rows=1) (actual time=0.00457..0.00466 rows=1 loops=…
            -> Single-row covering index lookup on ts using PRIMARY (id = tbl.tablespace_id)  (cost=0.35 rows=1) (actual time=876e-6..876e-6 rows=0 loops=1)
        -> Constant row from stat  (cost=0.35 rows=1) (actual time=0.00485..0.00485 rows=0 loops=1)
-> Select #3 (subquery in projection; run only once)
    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=103e-6..181e-6 rows=1 loops=1)
-> Select #4 (subquery in projection; run only once)
    -> Limit: 1 row(s)  (cost=0.35 rows=1) (actual time=0.0042..0.0042 rows=0 loops=1)
        -> Filter: (__antelope_changes.seq is null)  (cost=0.35 rows=1) (actual time=0.0038..0.0038 rows=0 loops=1)
            -> Covering index lookup on __antelope_changes using seq (seq = NULL)  (cost=0.35 rows=1) (actual time=0.00344..0.00344 rows=0 loops=1)

```

```sql
SELECT c.epoch AS epoch, c.frontier AS frontier, c.high_water AS high_water, e.seq AS seq, e.op AS op, e.old_side AS old_side, e.new_side AS new_side FROM (SELECT CONCAT_WS(':', k.`epoch`, (SELECT LEFT(SHA2(CONCAT_WS(':', TABLE_COMMENT, UNIX_TIMESTAMP(CREATE_TIME)), 256), 36) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '__antelope_changes'), (SELECT b.`inst` FROM `__antelope_changes` AS b WHERE b.`seq` = 0)) AS epoch, k.`next_seq` - 1 AS frontier, (SELECT r.`high_water` FROM `__antelope_change_reaped` AS r WHERE r.`tbl` = 'nested-bench__notes') AS high_water FROM `__antelope_change_clock` AS k WHERE k.`id` = 1) AS c LEFT JOIN LATERAL (SELECT `ev`.`seq` AS seq, `ev`.`op` AS op, CASE WHEN (COALESCE(CASE WHEN `ev`.`old_row` IS NOT NULL THEN (SELECT TRUE AS `value` FROM (SELECT `ev`.`old_row` AS `value`) AS `s`) END, FALSE) OR COALESCE(CASE WHEN `ev`.`new_row` IS NOT NULL THEN (SELECT TRUE AS `value` FROM (SELECT `ev`.`new_row` AS `value`) AS `s`) END, FALSE)) THEN CASE WHEN `ev`.`old_row` IS NOT NULL THEN (SELECT CONCAT('{', '"doc":', COALESCE(CAST(JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', CAST(JSON_QUOTE((CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."_id"')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(`s`.`value`, '$."_id"')) AS CHAR) END)) AS JSON), '_instance', CAST(JSON_QUOTE(NULLIF((CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."_instance"')) IN ('STRING' COLLATE utf8mb4_bin …(6283 chars)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | system | NULL | NULL | NULL | 1 | 100 | Using temporary; Using filesort; Rematerialize (<derived6>)
1 | PRIMARY | <derived6> | ALL | NULL | NULL | NULL | 256 | 100 | Using where
6 | DEPENDENT DERIVED | ev | ALL | seq,tbl_seq | NULL | NULL | 11864 | 1 | Range checked for each record (index map: 0x6)
19 | DEPENDENT SUBQUERY | <derived22> | ALL | NULL | NULL | NULL | 2 | 100 | NULL
22 | DEPENDENT DERIVED | NULL | NULL | NULL | NULL | NULL | NULL | NULL | No tables used
20 | DEPENDENT SUBQUERY | <derived21> | ALL | NULL | NULL | NULL | 2 | 100 | NULL
21 | DEPENDENT DERIVED | NULL | NULL | NULL | NULL | NULL | NULL | NULL | No tables used
17 | DEPENDENT SUBQUERY | <derived18> | ALL | NULL | NULL | NULL | 2 | 100 | NULL
18 | DEPENDENT DERIVED | NULL | NULL | NULL | NULL | NULL | NULL | NULL | No tables used
15 | DEPENDENT SUBQUERY | <derived16> | ALL | NULL | NULL | NULL | 2 | 100 | NULL
16 | DEPENDENT DERIVED | NULL | NULL | NULL | NULL | NULL | NULL | NULL | No tables used
11 | DEPENDENT SUBQUERY | <derived14> | ALL | NULL | NULL | NULL | 2 | 100 | NULL
14 | DEPENDENT DERIVED | NULL | NULL | NULL | NULL | NULL | NULL | NULL | No tables used
12 | DEPENDENT SUBQUERY | <derived13> | ALL | NULL | NULL | NULL | 2 | 100 | NULL
13 | DEPENDENT DERIVED | NULL | NULL | NULL | NULL | NULL | NULL | NULL | No tables used
9 | DEPENDENT SUBQUERY | <derived10> | ALL | NULL | NULL | NULL | 2 | 100 | NULL
10 | DEPENDENT DERIVED | NULL | NULL | NULL | NULL | NULL | NULL | NULL | No tables used
7 | DEPENDENT SUBQUERY | <derived8> | ALL | NULL | NULL | NULL | 2 | 100 | NULL
8 | DEPENDENT DERIVED | NULL | NULL | NULL | NULL | NULL | NULL | NULL | No tables used
2 | DERIVED | k | const | PRIMARY | PRIMARY | 1 | 1 | 100 | NULL
5 | SUBQUERY | NULL | NULL | NULL | NULL | NULL | NULL | NULL | no matching row in const table
4 | SUBQUERY | b | const | seq | seq | 9 | 1 | 100 | NULL
3 | SUBQUERY | cat | index | PRIMARY | name | 194 | 1 | 100 | Using index
3 | SUBQUERY | sch | eq_ref | PRIMARY,catalog_id | catalog_id | 202 | 1 | 100 | Using index
3 | SUBQUERY | tbl | eq_ref | schema_id | schema_id | 202 | 1 | 100 | Using where
3 | SUBQUERY | col | eq_ref | PRIMARY | PRIMARY | 8 | 1 | 100 | Using index
3 | SUBQUERY | ts | eq_ref | PRIMARY | PRIMARY | 8 | 1 | 100 | Using index
3 | SUBQUERY | stat | const | PRIMARY | PRIMARY | 388 | 1 | 100 | Impossible ON condition

EXPLAIN ANALYZE
-> Sort row IDs: e.seq  (actual time=7.65..7.65 rows=14 loops=1)
    -> Table scan on <temporary>  (cost=90.3..96 rows=256) (actual time=7.64..7.64 rows=14 loops=1)
        -> Temporary table  (cost=90.3..90.3 rows=256) (actual time=7.64..7.64 rows=14 loops=1)
            -> Nested loop left join  (cost=31.3 rows=256) (actual time=7.61..7.61 rows=14 loops=1)
                -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=254e-6..323e-6 rows=1 loops=1)
                -> Table scan on e  (cost=31.3 rows=119) (actual time=7.61..7.61 rows=14 loops=1)
                    -> Materialize  (cost=-1e+12 rows=119) (actual time=7.6..7.6 rows=14 loops=1)
                        -> Limit: 256 row(s)  (cost=483 rows=119) (actual time=3.66..7.16 rows=14 loops=1)
                            -> Filter: ((ev.inst = 'small') and (ev.tbl = 'nested-bench__notes') and (ev.seq > 6008) and (ev.seq <= '12022'))  (cost=483 rows=11…
                                -> Index range scan on ev (re-planned for each iteration)  (cost=483 rows=11864) (actual time=0.0227..6.17 rows=12023 loops=1)
                        -> Select #7 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (actual time=0.0019..0.00204 rows=1 loops=14)
                                -> Materialize  (cost=0.23..0.23 rows=1) (actual time=0.00155..0.00155 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=109e-6..152e-6 rows=1 loops=14)
                        -> Select #9 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (never executed)
                                -> Materialize  (cost=0.23..0.23 rows=1) (never executed)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (never executed)
                        -> Select #11 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (actual time=0.00104..0.0012 rows=1 loops=14)
                                -> Materialize  (cost=0.23..0.23 rows=1) (actual time=736e-6..736e-6 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=90.2e-6..127e-6 rows=1 loops=14)
                        -> Select #15 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (actual time=940e-6..0.00106 rows=1 loops=14)
                                -> Materialize  (cost=0.23..0.23 rows=1) (actual time=638e-6..638e-6 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=82.3e-6..118e-6 rows=1 loops=14)
                        -> Select #17 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (never executed)
                                -> Materialize  (cost=0.23..0.23 rows=1) (never executed)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (never executed)
                        -> Select #19 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (actual time=0.00261..0.00279 rows=1 loops=14)
                                -> Materialize  (cost=0.23..0.23 rows=1) (actual time=0.00232..0.00232 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=77.4e-6..114e-6 rows=1 loops=14)

```

```sql
SELECT `next_seq` AS next_seq, `epoch` AS epoch FROM `__antelope_change_clock` WHERE `id` = 1 FOR UPDATE SKIP LOCKED
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_change_clock | const | PRIMARY | PRIMARY | 1 | 1 | 100 | NULL

EXPLAIN ANALYZE
-> Rows fetched before execution  (cost=0..0 rows=1) (actual time=368e-6..450e-6 rows=1 loops=1)

```

```sql
SELECT `id` AS id FROM `__antelope_changes` WHERE `seq` IS NULL ORDER BY `id` LIMIT 10000
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_changes | ref | seq,tbl_seq | seq | 9 | 1 | 100 | Using where; Using index

EXPLAIN ANALYZE
-> Limit: 10000 row(s)  (cost=0.35 rows=1) (actual time=0.00537..0.00537 rows=0 loops=1)
    -> Filter: (__antelope_changes.seq is null)  (cost=0.35 rows=1) (actual time=0.00475..0.00475 rows=0 loops=1)
        -> Covering index lookup on __antelope_changes using seq (seq = NULL)  (cost=0.35 rows=1) (actual time=0.00426..0.00426 rows=0 loops=1)

```

```sql
UPDATE `__antelope_changes` AS c JOIN JSON_TABLE('[\"6014\"]', '$[*]' COLUMNS (n FOR ORDINALITY, id BIGINT UNSIGNED PATH '$')) AS v ON c.`id` = v.id SET c.`seq` = CAST('6009' AS UNSIGNED) + v.n - 1, c.`sequenced_at` = UTC_TIMESTAMP(6) WHERE c.`id` IN (CAST('6014' AS UNSIGNED))
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | UPDATE | c | const | PRIMARY | PRIMARY | 8 | 1 | 100 | NULL
1 | SIMPLE | v | ref | <auto_key0> | <auto_key0> | 9 | 1 | 100 | Table function: json_table; Using temporary; Using where
```

```sql
UPDATE `__antelope_change_clock` SET `next_seq` = `next_seq` + 1 WHERE `id` = 1
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | UPDATE | __antelope_change_clock | range | PRIMARY | PRIMARY | 1 | 1 | 100 | Using where
```

```sql
SELECT DISTINCT `tbl` AS tbl FROM `__antelope_changes` WHERE `seq` > CAST('6008' AS UNSIGNED)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_changes | index | seq,tbl_seq | tbl_seq | 267 | 11864 | 50.69 | Using where; Using index

EXPLAIN ANALYZE
-> Group (no aggregates)  (cost=2628 rows=2) (actual time=3.04..3.04 rows=1 loops=1)
    -> Filter: (__antelope_changes.seq > 6008)  (cost=1243 rows=6014) (actual time=1.25..2.7 rows=6014 loops=1)
        -> Covering index scan on __antelope_changes using tbl_seq  (cost=1243 rows=11864) (actual time=0.0445..1.86 rows=12023 loops=1)

```

</details>
