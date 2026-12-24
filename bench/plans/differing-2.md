# Plans that differ

The statements of both modules where one reaches a table through another scan or index than the other. Back to [RESULTS.md](../RESULTS.md).

<details><summary>8.4, <code>feed:own:changes:bare</code>, before: @antelopejs/mysql 0.2.14</summary>

```sql
UPDATE /*+ NO_MERGE(`t1`) */ `nested-bench__notes` AS `w0` JOIN (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`label`, `t0`.`_extra` FROM `nested-bench__notes` AS `t0` WHERE (`t0`.`_instance` = 'small') AND (`t0`.`_id` = 'note-000000') FOR UPDATE) AS `t1` ON `w0`.`_instance` = `t1`.`_instance` AND `w0`.`_id` = `t1`.`_id` SET `w0`.`label` = 'write 1798016006920 4' WHERE (NOT (`w0`.`label` <=> 'write 1798016006920 4'))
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
-> Rows fetched before execution  (cost=0..0 rows=1) (actual time=175e-6..233e-6 rows=1 loops=1)
-> Select #2 (subquery in projection; run only once)
    -> Nested loop left join  (cost=2.43 rows=1) (actual time=0.0375..0.0401 rows=1 loops=1)
        -> Nested loop left join  (cost=2.08 rows=1) (actual time=0.0319..0.0344 rows=1 loops=1)
            -> Nested loop left join  (cost=1.73 rows=1) (actual time=0.0301..0.0326 rows=1 loops=1)
                -> Nested loop inner join  (cost=1.38 rows=1) (actual time=0.025..0.0271 rows=1 loops=1)
                    -> Nested loop inner join  (cost=0.7 rows=1) (actual time=0.00996..0.0117 rows=1 loops=1)
                        -> Covering index scan on cat using name  (cost=0.35 rows=1) (actual time=0.00365..0.00512 rows=1 loops=1)
                        -> Single-row covering index lookup on sch using catalog_id (catalog_id=cat.id, name=database())  (cost=0.35 rows=1) (actual time=0.0052…
                    -> Filter: ((0 <> can_access_table(sch.`name`,tbl.`name`)) and (0 <> is_visible_dd_object(tbl.hidden)))  (cost=0.676 rows=1) (actual time=0.…
                        -> Single-row index lookup on tbl using schema_id (schema_id=sch.id, name='__antelope_changes')  (cost=0.676 rows=1) (actual time=0.0115…
                -> Single-row covering index lookup on col using PRIMARY (id=tbl.collation_id)  (cost=0.35 rows=1) (actual time=0.00484..0.00493 rows=1 loops=1)
            -> Single-row covering index lookup on ts using PRIMARY (id=tbl.tablespace_id)  (cost=0.35 rows=1) (actual time=991e-6..991e-6 rows=0 loops=1)
        -> Constant row from stat  (cost=0.35..0.35 rows=1) (actual time=0.00407..0.00407 rows=0 loops=1)
-> Select #3 (subquery in projection; run only once)
    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=97e-6..157e-6 rows=1 loops=1)
-> Select #4 (subquery in projection; run only once)
    -> Limit: 1 row(s)  (cost=0.35 rows=1) (actual time=0.00311..0.00311 rows=0 loops=1)
        -> Filter: (__antelope_changes.seq is null)  (cost=0.35 rows=1) (actual time=0.00274..0.00274 rows=0 loops=1)
            -> Covering index lookup on __antelope_changes using seq (seq=NULL)  (cost=0.35 rows=1) (actual time=0.00247..0.00247 rows=0 loops=1)

```

```sql
SELECT c.epoch AS epoch, c.frontier AS frontier, c.high_water AS high_water, e.seq AS seq, e.op AS op, e.old_side AS old_side, e.new_side AS new_side FROM (SELECT CONCAT_WS(':', k.`epoch`, (SELECT LEFT(SHA2(CONCAT_WS(':', TABLE_COMMENT, UNIX_TIMESTAMP(CREATE_TIME)), 256), 36) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '__antelope_changes'), (SELECT b.`inst` FROM `__antelope_changes` AS b WHERE b.`seq` = 0)) AS epoch, k.`next_seq` - 1 AS frontier, (SELECT r.`high_water` FROM `__antelope_change_reaped` AS r WHERE r.`tbl` = 'nested-bench__notes') AS high_water FROM `__antelope_change_clock` AS k WHERE k.`id` = 1) AS c LEFT JOIN LATERAL (SELECT `ev`.`seq` AS seq, `ev`.`op` AS op, CASE WHEN (COALESCE(CASE WHEN `ev`.`old_row` IS NOT NULL THEN (SELECT TRUE AS `value` FROM (SELECT `ev`.`old_row` AS `value`) AS `s`) END, FALSE) OR COALESCE(CASE WHEN `ev`.`new_row` IS NOT NULL THEN (SELECT TRUE AS `value` FROM (SELECT `ev`.`new_row` AS `value`) AS `s`) END, FALSE)) THEN CASE WHEN `ev`.`old_row` IS NOT NULL THEN (SELECT CONCAT('{', '"doc":', COALESCE(CAST(JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', CAST(JSON_QUOTE((CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."_id"')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(`s`.`value`, '$."_id"')) AS CHAR) END)) AS JSON), '_instance', CAST(JSON_QUOTE(NULLIF((CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."_instance"')) IN ('STRING' COLLATE utf8mb4_bin …(6284 chars)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | system | NULL | NULL | NULL | 1 | 100 | Using temporary; Using filesort; Rematerialize (<derived6>)
1 | PRIMARY | <derived6> | ALL | NULL | NULL | NULL | 200 | 100 | Using where
6 | DEPENDENT DERIVED | ev | ALL | seq,tbl_seq | NULL | NULL | 17819 | 1.13 | Using where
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
-> Sort row IDs: e.seq  (actual time=7.11..7.11 rows=14 loops=1)
    -> Table scan on <temporary>  (cost=45..50 rows=200) (actual time=7.1..7.1 rows=14 loops=1)
        -> Temporary table  (cost=45..45 rows=200) (actual time=7.1..7.1 rows=14 loops=1)
            -> Nested loop left join  (cost=25 rows=200) (actual time=7.07..7.07 rows=14 loops=1)
                -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=108e-6..186e-6 rows=1 loops=1)
                -> Table scan on e  (cost=1881..25 rows=201) (actual time=7.07..7.07 rows=14 loops=1)
                    -> Materialize  (cost=1890..1890 rows=200) (actual time=7.07..7.07 rows=14 loops=1)
                        -> Limit: 256 row(s)  (cost=1870 rows=201) (actual time=0.00949..6.63 rows=14 loops=1)
                            -> Filter: ((ev.inst = 'small') and (ev.tbl = 'nested-bench__notes') and (ev.seq > 12026) and (ev.seq <= '18040'))  (cost=1870 rows=…
                                -> Index range scan on ev using seq over (12026 < seq)  (cost=1870 rows=17819) (actual time=0.0076..6.2 rows=6014 loops=1)
                        -> Select #7 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.61..2.61 rows=1) (actual time=0.00213..0.00227 rows=1 loops=14)
                                -> Materialize  (cost=0.1..0.1 rows=1) (actual time=0.00179..0.00179 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=78.1e-6..122e-6 rows=1 loops=14)
                        -> Select #9 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.61..2.61 rows=1) (never executed)
                                -> Materialize  (cost=0.1..0.1 rows=1) (never executed)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (never executed)
                        -> Select #11 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.61..2.61 rows=1) (actual time=973e-6..0.00112 rows=1 loops=14)
                                -> Materialize  (cost=0.1..0.1 rows=1) (actual time=673e-6..673e-6 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=71.7e-6..137e-6 rows=1 loops=14)
                        -> Select #15 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.61..2.61 rows=1) (actual time=794e-6..906e-6 rows=1 loops=14)
                                -> Materialize  (cost=0.1..0.1 rows=1) (actual time=528e-6..528e-6 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=71.5e-6..122e-6 rows=1 loops=14)
                        -> Select #17 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.61..2.61 rows=1) (never executed)
                                -> Materialize  (cost=0.1..0.1 rows=1) (never executed)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (never executed)
                        -> Select #19 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.61..2.61 rows=1) (actual time=0.00281..0.00295 rows=1 loops=14)
                                -> Materialize  (cost=0.1..0.1 rows=1) (actual time=0.00252..0.00252 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=77.4e-6..112e-6 rows=1 loops=14)

```

```sql
SELECT `next_seq` AS next_seq, `epoch` AS epoch FROM `__antelope_change_clock` WHERE `id` = 1 FOR UPDATE SKIP LOCKED
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_change_clock | const | PRIMARY | PRIMARY | 1 | 1 | 100 | NULL

EXPLAIN ANALYZE
-> Rows fetched before execution  (cost=0..0 rows=1) (actual time=195e-6..250e-6 rows=1 loops=1)

```

```sql
SELECT `id` AS id FROM `__antelope_changes` WHERE `seq` IS NULL ORDER BY `id` LIMIT 10000
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_changes | ref | seq,tbl_seq | seq | 9 | 1 | 100 | Using where; Using index

EXPLAIN ANALYZE
-> Limit: 10000 row(s)  (cost=0.35 rows=1) (actual time=0.0051..0.0051 rows=0 loops=1)
    -> Filter: (__antelope_changes.seq is null)  (cost=0.35 rows=1) (actual time=0.0046..0.0046 rows=0 loops=1)
        -> Covering index lookup on __antelope_changes using seq (seq=NULL)  (cost=0.35 rows=1) (actual time=0.00422..0.00422 rows=0 loops=1)

```

```sql
UPDATE `__antelope_changes` AS c JOIN JSON_TABLE('[\"12035\"]', '$[*]' COLUMNS (n FOR ORDINALITY, id BIGINT UNSIGNED PATH '$')) AS v ON c.`id` = v.id SET c.`seq` = CAST('12027' AS UNSIGNED) + v.n - 1, c.`sequenced_at` = UTC_TIMESTAMP(6) WHERE c.`id` IN (CAST('12035' AS UNSIGNED))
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
SELECT DISTINCT `tbl` AS tbl FROM `__antelope_changes` WHERE `seq` > CAST('12026' AS UNSIGNED)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_changes | index | seq,tbl_seq | tbl_seq | 267 | 17819 | 33.75 | Using where; Using index

EXPLAIN ANALYZE
-> Group (no aggregates)  (cost=2472 rows=3) (actual time=4.01..4.01 rows=1 loops=1)
    -> Filter: (__antelope_changes.seq > 12026)  (cost=1870 rows=6014) (actual time=2.33..3.7 rows=6014 loops=1)
        -> Covering index scan on __antelope_changes using tbl_seq  (cost=1870 rows=17819) (actual time=0.0408..2.54 rows=18041 loops=1)

```

</details>
