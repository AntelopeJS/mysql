# 9.7: From a write to its event

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>feed:quiet:changes:bare</code>: declared index not used</summary>

```sql
UPDATE /*+ NO_MERGE(`t1`) */ `nested-bench__notes` AS `w0` JOIN (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`label`, `t0`.`_extra` FROM `nested-bench__notes` AS `t0` WHERE (`t0`.`_instance` = 'small') AND (`t0`.`_id` = 'note-000000') FOR UPDATE) AS `t1` ON `w0`.`_instance` = `t1`.`_instance` AND `w0`.`_id` = `t1`.`_id` SET `w0`.`label` = 'write 1797986789464 5' WHERE (NOT (`w0`.`label` <=> 'write 1797986789464 5'))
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
-> Rows fetched before execution  (cost=0..0 rows=1) (actual time=278e-6..388e-6 rows=1 loops=1)
-> Select #2 (subquery in projection; run only once)
    -> Nested loop left join  (cost=2.49 rows=1) (actual time=0.0253..0.0279 rows=1 loops=1)
        -> Nested loop left join  (cost=2.14 rows=1) (actual time=0.0219..0.0244 rows=1 loops=1)
            -> Nested loop left join  (cost=1.79 rows=1) (actual time=0.0209..0.0233 rows=1 loops=1)
                -> Nested loop inner join  (cost=1.44 rows=1) (actual time=0.018..0.02 rows=1 loops=1)
                    -> Nested loop inner join  (cost=0.7 rows=1) (actual time=0.00795..0.00958 rows=1 loops=1)
                        -> Covering index scan on cat using name  (cost=0.35 rows=1) (actual time=0.00291..0.00424 rows=1 loops=1)
                        -> Single-row covering index lookup on sch using catalog_id (catalog_id = cat.id, name = database())  (cost=0.35 rows=1) (actual time=0.…
                    -> Filter: ((0 <> can_access_table(sch.`name`,tbl.`name`)) and (0 <> is_visible_dd_object(tbl.hidden)))  (cost=0.741 rows=1) (actual time=0.…
                        -> Single-row index lookup on tbl using schema_id (schema_id = sch.id, name = '__antelope_changes')  (cost=0.741 rows=1) (actual time=0.…
                -> Single-row covering index lookup on col using PRIMARY (id = tbl.collation_id)  (cost=0.35 rows=1) (actual time=0.00262..0.00272 rows=1 loops=…
            -> Single-row covering index lookup on ts using PRIMARY (id = tbl.tablespace_id)  (cost=0.35 rows=1) (actual time=561e-6..561e-6 rows=0 loops=1)
        -> Constant row from stat  (cost=0.35 rows=1) (actual time=0.00249..0.00249 rows=0 loops=1)
-> Select #3 (subquery in projection; run only once)
    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=129e-6..192e-6 rows=1 loops=1)
-> Select #4 (subquery in projection; run only once)
    -> Limit: 1 row(s)  (cost=0.35 rows=1) (actual time=0.0429..0.0429 rows=0 loops=1)
        -> Filter: (__antelope_changes.seq is null)  (cost=0.35 rows=1) (actual time=0.0424..0.0424 rows=0 loops=1)
            -> Covering index lookup on __antelope_changes using seq (seq = NULL)  (cost=0.35 rows=1) (actual time=0.042..0.042 rows=0 loops=1)

```

```sql
SELECT c.epoch AS epoch, c.frontier AS frontier, c.high_water AS high_water, e.seq AS seq, e.op AS op, e.old_side AS old_side, e.new_side AS new_side FROM (SELECT CONCAT_WS(':', k.`epoch`, (SELECT LEFT(SHA2(CONCAT_WS(':', TABLE_COMMENT, UNIX_TIMESTAMP(CREATE_TIME)), 256), 36) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '__antelope_changes'), (SELECT b.`inst` FROM `__antelope_changes` AS b WHERE b.`seq` = 0)) AS epoch, k.`next_seq` - 1 AS frontier, (SELECT r.`high_water` FROM `__antelope_change_reaped` AS r WHERE r.`tbl` = 'nested-bench__notes') AS high_water FROM `__antelope_change_clock` AS k WHERE k.`id` = 1) AS c LEFT JOIN LATERAL (SELECT `ev`.`seq` AS seq, `ev`.`op` AS op, CASE WHEN (COALESCE(CASE WHEN `ev`.`old_row` IS NOT NULL THEN (SELECT TRUE AS `value` FROM (SELECT `ev`.`old_row` AS `value`) AS `s`) END, FALSE) OR COALESCE(CASE WHEN `ev`.`new_row` IS NOT NULL THEN (SELECT TRUE AS `value` FROM (SELECT `ev`.`new_row` AS `value`) AS `s`) END, FALSE)) THEN CASE WHEN `ev`.`old_row` IS NOT NULL THEN (SELECT CONCAT('{', '"doc":', COALESCE(CAST(JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', CAST(JSON_QUOTE((CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."_id"')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(`s`.`value`, '$."_id"')) AS CHAR) END)) AS JSON), '_instance', CAST(JSON_QUOTE(NULLIF((CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."_instance"')) IN ('STRING' COLLATE utf8mb4_bin …(6284 chars)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | system | NULL | NULL | NULL | 1 | 100 | Using temporary; Using filesort; Rematerialize (<derived6>)
1 | PRIMARY | <derived6> | ALL | NULL | NULL | NULL | 2 | 100 | Using where
6 | DEPENDENT DERIVED | ev | range | seq,tbl_seq | seq | 9 | 5 | 5 | Using index condition; Using where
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
-> Sort row IDs: e.seq  (actual time=0.192..0.193 rows=5 loops=1)
    -> Table scan on <temporary>  (cost=4.45..5.71 rows=2) (actual time=0.185..0.186 rows=5 loops=1)
        -> Temporary table  (cost=3.19..3.19 rows=2) (actual time=0.185..0.185 rows=5 loops=1)
            -> Nested loop left join  (cost=2.73 rows=2) (actual time=0.175..0.177 rows=5 loops=1)
                -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=214e-6..254e-6 rows=1 loops=1)
                -> Table scan on e  (cost=2.73 rows=0.25) (actual time=0.173..0.174 rows=5 loops=1)
                    -> Materialize  (cost=-1e+12 rows=0.25) (actual time=0.173..0.173 rows=5 loops=1)
                        -> Limit: 256 row(s)  (cost=2.51 rows=0.25) (actual time=0.0125..0.0226 rows=5 loops=1)
                            -> Filter: ((ev.inst = 'small') and (ev.tbl = 'nested-bench__notes'))  (cost=2.51 rows=0.25) (actual time=0.012..0.0214 rows=5 loops…
                                -> Index range scan on ev using seq over (12017 < seq), with index condition: ((ev.seq > 12017) and (ev.seq <= '12022'))  (cost=…
                        -> Select #7 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (actual time=0.00148..0.00163 rows=1 loops=5)
                                -> Materialize  (cost=0.23..0.23 rows=1) (actual time=0.00105..0.00105 rows=1 loops=5)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=89.2e-6..138e-6 rows=1 loops=5)
                        -> Select #9 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (never executed)
                                -> Materialize  (cost=0.23..0.23 rows=1) (never executed)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (never executed)
                        -> Select #11 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (actual time=0.00114..0.0013 rows=1 loops=5)
                                -> Materialize  (cost=0.23..0.23 rows=1) (actual time=880e-6..880e-6 rows=1 loops=5)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=76.4e-6..118e-6 rows=1 loops=5)
                        -> Select #15 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (actual time=900e-6..0.00102 rows=1 loops=5)
                                -> Materialize  (cost=0.23..0.23 rows=1) (actual time=637e-6..637e-6 rows=1 loops=5)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=73e-6..108e-6 rows=1 loops=5)
                        -> Select #17 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (never executed)
                                -> Materialize  (cost=0.23..0.23 rows=1) (never executed)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (never executed)
                        -> Select #19 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (actual time=918e-6..0.00107 rows=1 loops=5)
                                -> Materialize  (cost=0.23..0.23 rows=1) (actual time=629e-6..629e-6 rows=1 loops=5)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=74.2e-6..110e-6 rows=1 loops=5)

```

```sql
SELECT `next_seq` AS next_seq, `epoch` AS epoch FROM `__antelope_change_clock` WHERE `id` = 1 FOR UPDATE SKIP LOCKED
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_change_clock | const | PRIMARY | PRIMARY | 1 | 1 | 100 | NULL

EXPLAIN ANALYZE
-> Rows fetched before execution  (cost=0..0 rows=1) (actual time=260e-6..345e-6 rows=1 loops=1)

```

```sql
SELECT `id` AS id FROM `__antelope_changes` WHERE `seq` IS NULL ORDER BY `id` LIMIT 10000
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_changes | ref | seq,tbl_seq | seq | 9 | 1 | 100 | Using where; Using index

EXPLAIN ANALYZE
-> Limit: 10000 row(s)  (cost=0.35 rows=1) (actual time=0.00605..0.00605 rows=0 loops=1)
    -> Filter: (__antelope_changes.seq is null)  (cost=0.35 rows=1) (actual time=0.00543..0.00543 rows=0 loops=1)
        -> Covering index lookup on __antelope_changes using seq (seq = NULL)  (cost=0.35 rows=1) (actual time=0.00488..0.00488 rows=0 loops=1)

```

```sql
UPDATE `__antelope_changes` AS c JOIN JSON_TABLE('[\"12024\"]', '$[*]' COLUMNS (n FOR ORDINALITY, id BIGINT UNSIGNED PATH '$')) AS v ON c.`id` = v.id SET c.`seq` = CAST('12018' AS UNSIGNED) + v.n - 1, c.`sequenced_at` = UTC_TIMESTAMP(6) WHERE c.`id` IN (CAST('12024' AS UNSIGNED))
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
SELECT DISTINCT `tbl` AS tbl FROM `__antelope_changes` WHERE `seq` > CAST('12017' AS UNSIGNED)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_changes | range | seq,tbl_seq | seq | 9 | 5 | 100 | Using index condition; Using temporary

EXPLAIN ANALYZE
-> Table scan on <temporary>  (cost=4.17..6.22 rows=5) (actual time=0.0297..0.03 rows=1 loops=1)
    -> Temporary table with deduplication  (cost=3.66..3.66 rows=5) (actual time=0.0284..0.0284 rows=1 loops=1)
        -> Index range scan on __antelope_changes using seq over (12017 < seq), with index condition: (__antelope_changes.seq > 12017)  (cost=2.51 rows=5) (actu…

```

</details>
