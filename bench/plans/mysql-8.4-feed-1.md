# 8.4: From a write to its event

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>feed:own:changes:bare</code>: declared index not used</summary>

```sql
UPDATE /*+ NO_MERGE(`t1`) */ `nested-bench__notes` AS `w0` JOIN (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`label`, `t0`.`_extra` FROM `nested-bench__notes` AS `t0` WHERE (`t0`.`_instance` = 'small') AND (`t0`.`_id` = 'note-000000') FOR UPDATE) AS `t1` ON `w0`.`_instance` = `t1`.`_instance` AND `w0`.`_id` = `t1`.`_id` SET `w0`.`label` = 'write 1798015944647 4' WHERE (NOT (`w0`.`label` <=> 'write 1798015944647 4'))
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
-> Rows fetched before execution  (cost=0..0 rows=1) (actual time=178e-6..221e-6 rows=1 loops=1)
-> Select #2 (subquery in projection; run only once)
    -> Nested loop left join  (cost=2.43 rows=1) (actual time=0.0392..0.0417 rows=1 loops=1)
        -> Nested loop left join  (cost=2.08 rows=1) (actual time=0.0334..0.0358 rows=1 loops=1)
            -> Nested loop left join  (cost=1.73 rows=1) (actual time=0.032..0.0343 rows=1 loops=1)
                -> Nested loop inner join  (cost=1.38 rows=1) (actual time=0.0271..0.0292 rows=1 loops=1)
                    -> Nested loop inner join  (cost=0.7 rows=1) (actual time=0.0114..0.013 rows=1 loops=1)
                        -> Covering index scan on cat using name  (cost=0.35 rows=1) (actual time=0.00434..0.00573 rows=1 loops=1)
                        -> Single-row covering index lookup on sch using catalog_id (catalog_id=cat.id, name=database())  (cost=0.35 rows=1) (actual time=0.0059…
                    -> Filter: ((0 <> can_access_table(sch.`name`,tbl.`name`)) and (0 <> is_visible_dd_object(tbl.hidden)))  (cost=0.676 rows=1) (actual time=0.…
                        -> Single-row index lookup on tbl using schema_id (schema_id=sch.id, name='__antelope_changes')  (cost=0.676 rows=1) (actual time=0.0122…
                -> Single-row covering index lookup on col using PRIMARY (id=tbl.collation_id)  (cost=0.35 rows=1) (actual time=0.00455..0.00463 rows=1 loops=1)
            -> Single-row covering index lookup on ts using PRIMARY (id=tbl.tablespace_id)  (cost=0.35 rows=1) (actual time=960e-6..960e-6 rows=0 loops=1)
        -> Constant row from stat  (cost=0.35..0.35 rows=1) (actual time=0.00435..0.00435 rows=0 loops=1)
-> Select #3 (subquery in projection; run only once)
    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=71e-6..127e-6 rows=1 loops=1)
-> Select #4 (subquery in projection; run only once)
    -> Limit: 1 row(s)  (cost=0.35 rows=1) (actual time=0.00386..0.00386 rows=0 loops=1)
        -> Filter: (__antelope_changes.seq is null)  (cost=0.35 rows=1) (actual time=0.00328..0.00328 rows=0 loops=1)
            -> Covering index lookup on __antelope_changes using seq (seq=NULL)  (cost=0.35 rows=1) (actual time=0.00301..0.00301 rows=0 loops=1)

```

```sql
SELECT c.epoch AS epoch, c.frontier AS frontier, c.high_water AS high_water, e.seq AS seq, e.op AS op, e.old_side AS old_side, e.new_side AS new_side FROM (SELECT CONCAT_WS(':', k.`epoch`, (SELECT LEFT(SHA2(CONCAT_WS(':', TABLE_COMMENT, UNIX_TIMESTAMP(CREATE_TIME)), 256), 36) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '__antelope_changes'), (SELECT b.`inst` FROM `__antelope_changes` AS b WHERE b.`seq` = 0)) AS epoch, k.`next_seq` - 1 AS frontier, (SELECT r.`high_water` FROM `__antelope_change_reaped` AS r WHERE r.`tbl` = 'nested-bench__notes') AS high_water FROM `__antelope_change_clock` AS k WHERE k.`id` = 1) AS c LEFT JOIN LATERAL (SELECT `ev`.`seq` AS seq, `ev`.`op` AS op, CASE WHEN `ev`.`old_row` IS NOT NULL THEN (SELECT CONCAT('{', '"doc":', COALESCE(CAST(JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', CAST(JSON_QUOTE((CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."_id"')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(`s`.`value`, '$."_id"')) AS CHAR) END)) AS JSON), '_instance', CAST(JSON_QUOTE(NULLIF((CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."_instance"')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(`s`.`value`, '$."_instance"')) AS CHAR) END), '')) AS JSON), 'label', CAST(JSON_QUOTE((CASE WHEN JSON_CONTAINS_PATH(`s`.`value`, 'one', '$."label"') THEN (CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."label"')) IN ('STRING' COLLATE utf8mb4_bin))  …(5527 chars)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | system | NULL | NULL | NULL | 1 | 100 | Using temporary; Using filesort; Rematerialize (<derived6>)
1 | PRIMARY | <derived6> | ALL | NULL | NULL | NULL | 256 | 100 | Using where
6 | DEPENDENT DERIVED | ev | ALL | seq,tbl_seq | NULL | NULL | 11886 | 1 | Range checked for each record (index map: 0x6)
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
-> Sort row IDs: e.seq  (actual time=7.19..7.19 rows=14 loops=1)
    -> Table scan on <temporary>  (cost=56.9..62.6 rows=256) (actual time=7.18..7.18 rows=14 loops=1)
        -> Temporary table  (cost=56.9..56.9 rows=256) (actual time=7.18..7.18 rows=14 loops=1)
            -> Nested loop left join  (cost=31.3 rows=256) (actual time=7.16..7.17 rows=14 loops=1)
                -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=121e-6..155e-6 rows=1 loops=1)
                -> Table scan on e  (cost=493..31.3 rows=119) (actual time=7.15..7.15 rows=14 loops=1)
                    -> Materialize  (cost=510..510 rows=256) (actual time=7.15..7.15 rows=14 loops=1)
                        -> Limit: 256 row(s)  (cost=485 rows=119) (actual time=3.39..6.85 rows=14 loops=1)
                            -> Filter: ((ev.inst = 'small') and (ev.tbl = 'nested-bench__notes') and (ev.seq > 6009) and (ev.seq <= '12023'))  (cost=485 rows=11…
                                -> Index range scan on ev (re-planned for each iteration)  (cost=485 rows=11886) (actual time=0.0194..6.07 rows=12024 loops=1)
                        -> Select #7 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.61..2.61 rows=1) (actual time=0.00159..0.00178 rows=1 loops=14)
                                -> Materialize  (cost=0.1..0.1 rows=1) (actual time=0.00122..0.00122 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=77.4e-6..166e-6 rows=1 loops=14)
                        -> Select #9 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.61..2.61 rows=1) (actual time=0.00113..0.00127 rows=1 loops=14)
                                -> Materialize  (cost=0.1..0.1 rows=1) (actual time=822e-6..822e-6 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=73.1e-6..177e-6 rows=1 loops=14)

```

```sql
SELECT `next_seq` AS next_seq, `epoch` AS epoch FROM `__antelope_change_clock` WHERE `id` = 1 FOR UPDATE SKIP LOCKED
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_change_clock | const | PRIMARY | PRIMARY | 1 | 1 | 100 | NULL

EXPLAIN ANALYZE
-> Rows fetched before execution  (cost=0..0 rows=1) (actual time=167e-6..229e-6 rows=1 loops=1)

```

```sql
SELECT `id` AS id FROM `__antelope_changes` WHERE `seq` IS NULL ORDER BY `id` LIMIT 10000
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_changes | ref | seq,tbl_seq | seq | 9 | 1 | 100 | Using where; Using index

EXPLAIN ANALYZE
-> Limit: 10000 row(s)  (cost=0.35 rows=1) (actual time=0.00514..0.00514 rows=0 loops=1)
    -> Filter: (__antelope_changes.seq is null)  (cost=0.35 rows=1) (actual time=0.00461..0.00461 rows=0 loops=1)
        -> Covering index lookup on __antelope_changes using seq (seq=NULL)  (cost=0.35 rows=1) (actual time=0.0042..0.0042 rows=0 loops=1)

```

```sql
UPDATE `__antelope_changes` AS c JOIN JSON_TABLE('[\"6015\"]', '$[*]' COLUMNS (n FOR ORDINALITY, id BIGINT UNSIGNED PATH '$')) AS v ON c.`id` = v.id SET c.`seq` = CAST('6010' AS UNSIGNED) + v.n - 1, c.`sequenced_at` = UTC_TIMESTAMP(6) WHERE c.`id` IN (CAST('6015' AS UNSIGNED))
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
SELECT DISTINCT `tbl` AS tbl FROM `__antelope_changes` WHERE `seq` > CAST('6009' AS UNSIGNED)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_changes | index | seq,tbl_seq | tbl_seq | 267 | 11886 | 50.6 | Using where; Using index

EXPLAIN ANALYZE
-> Group (no aggregates)  (cost=1846 rows=2) (actual time=2.91..2.91 rows=1 loops=1)
    -> Filter: (__antelope_changes.seq > 6009)  (cost=1245 rows=6014) (actual time=1.28..2.59 rows=6014 loops=1)
        -> Covering index scan on __antelope_changes using tbl_seq  (cost=1245 rows=11886) (actual time=0.0387..1.76 rows=12024 loops=1)

```

</details>
