# Plans that differ

The statements of both modules where one reaches a table through another scan or index than the other. Back to [RESULTS.md](../RESULTS.md).

<details><summary>9.7, <code>feed:own:changes:bare</code>, after</summary>

```sql
UPDATE /*+ NO_MERGE(`t1`) */ `nested-bench__notes` AS `w0` JOIN (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`label`, `t0`.`_extra` FROM `nested-bench__notes` AS `t0` WHERE (`t0`.`_instance` = 'small') AND (`t0`.`_id` = 'note-000000') FOR UPDATE) AS `t1` ON `w0`.`_instance` = `t1`.`_instance` AND `w0`.`_id` = `t1`.`_id` SET `w0`.`label` = 'write 1798016065146 4' WHERE (NOT (`w0`.`label` <=> 'write 1798016065146 4'))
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
-> Rows fetched before execution  (cost=0..0 rows=1) (actual time=306e-6..350e-6 rows=1 loops=1)
-> Select #2 (subquery in projection; run only once)
    -> Nested loop left join  (cost=2.46 rows=1) (actual time=0.0379..0.0403 rows=1 loops=1)
        -> Nested loop left join  (cost=2.11 rows=1) (actual time=0.0316..0.0339 rows=1 loops=1)
            -> Nested loop left join  (cost=1.76 rows=1) (actual time=0.0303..0.0324 rows=1 loops=1)
                -> Nested loop inner join  (cost=1.41 rows=1) (actual time=0.0258..0.0276 rows=1 loops=1)
                    -> Nested loop inner join  (cost=0.7 rows=1) (actual time=0.0111..0.0125 rows=1 loops=1)
                        -> Covering index scan on cat using name  (cost=0.35 rows=1) (actual time=0.0042..0.00536 rows=1 loops=1)
                        -> Single-row covering index lookup on sch using catalog_id (catalog_id = cat.id, name = database())  (cost=0.35 rows=1) (actual time=0.…
                    -> Filter: ((0 <> can_access_table(sch.`name`,tbl.`name`)) and (0 <> is_visible_dd_object(tbl.hidden)))  (cost=0.709 rows=1) (actual time=0.…
                        -> Single-row index lookup on tbl using schema_id (schema_id = sch.id, name = '__antelope_changes')  (cost=0.709 rows=1) (actual time=0.…
                -> Single-row covering index lookup on col using PRIMARY (id = tbl.collation_id)  (cost=0.35 rows=1) (actual time=0.0041..0.00418 rows=1 loops=1…
            -> Single-row covering index lookup on ts using PRIMARY (id = tbl.tablespace_id)  (cost=0.35 rows=1) (actual time=968e-6..968e-6 rows=0 loops=1)
        -> Constant row from stat  (cost=0.35 rows=1) (actual time=0.00439..0.00439 rows=0 loops=1)
-> Select #3 (subquery in projection; run only once)
    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=110e-6..191e-6 rows=1 loops=1)
-> Select #4 (subquery in projection; run only once)
    -> Limit: 1 row(s)  (cost=0.35 rows=1) (actual time=0.00463..0.00463 rows=0 loops=1)
        -> Filter: (__antelope_changes.seq is null)  (cost=0.35 rows=1) (actual time=0.00424..0.00424 rows=0 loops=1)
            -> Covering index lookup on __antelope_changes using seq (seq = NULL)  (cost=0.35 rows=1) (actual time=0.0039..0.0039 rows=0 loops=1)

```

```sql
SELECT c.epoch AS epoch, c.frontier AS frontier, c.high_water AS high_water, e.seq AS seq, e.op AS op, e.old_side AS old_side, e.new_side AS new_side FROM (SELECT CONCAT_WS(':', k.`epoch`, (SELECT LEFT(SHA2(CONCAT_WS(':', TABLE_COMMENT, UNIX_TIMESTAMP(CREATE_TIME)), 256), 36) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '__antelope_changes'), (SELECT b.`inst` FROM `__antelope_changes` AS b WHERE b.`seq` = 0)) AS epoch, k.`next_seq` - 1 AS frontier, (SELECT r.`high_water` FROM `__antelope_change_reaped` AS r WHERE r.`tbl` = 'nested-bench__notes') AS high_water FROM `__antelope_change_clock` AS k WHERE k.`id` = 1) AS c LEFT JOIN LATERAL (SELECT `ev`.`seq` AS seq, `ev`.`op` AS op, CASE WHEN `ev`.`old_row` IS NOT NULL THEN (SELECT CONCAT('{', '"doc":', COALESCE(CAST(JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', CAST(JSON_QUOTE((CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."_id"')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(`s`.`value`, '$."_id"')) AS CHAR) END)) AS JSON), '_instance', CAST(JSON_QUOTE(NULLIF((CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."_instance"')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(`s`.`value`, '$."_instance"')) AS CHAR) END), '')) AS JSON), 'label', CAST(JSON_QUOTE((CASE WHEN JSON_CONTAINS_PATH(`s`.`value`, 'one', '$."label"') THEN (CASE WHEN (JSON_TYPE(JSON_EXTRACT(`s`.`value`, '$."label"')) IN ('STRING' COLLATE utf8mb4_bin))  …(5527 chars)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | system | NULL | NULL | NULL | 1 | 100 | Using temporary; Using filesort; Rematerialize (<derived6>)
1 | PRIMARY | <derived6> | ALL | NULL | NULL | NULL | 256 | 100 | Using where
6 | DEPENDENT DERIVED | ev | ALL | seq,tbl_seq | NULL | NULL | 11572 | 1 | Range checked for each record (index map: 0x6)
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
-> Sort row IDs: e.seq  (actual time=6.75..6.75 rows=14 loops=1)
    -> Table scan on <temporary>  (cost=90.3..96 rows=256) (actual time=6.73..6.73 rows=14 loops=1)
        -> Temporary table  (cost=90.3..90.3 rows=256) (actual time=6.73..6.73 rows=14 loops=1)
            -> Nested loop left join  (cost=31.3 rows=256) (actual time=6.71..6.72 rows=14 loops=1)
                -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=202e-6..327e-6 rows=1 loops=1)
                -> Table scan on e  (cost=31.3 rows=116) (actual time=6.71..6.71 rows=14 loops=1)
                    -> Materialize  (cost=-1e+12 rows=116) (actual time=6.71..6.71 rows=14 loops=1)
                        -> Limit: 256 row(s)  (cost=460 rows=116) (actual time=3.1..6.43 rows=14 loops=1)
                            -> Filter: ((ev.inst = 'small') and (ev.tbl = 'nested-bench__notes') and (ev.seq > 6009) and (ev.seq <= '12023'))  (cost=460 rows=11…
                                -> Index range scan on ev (re-planned for each iteration)  (cost=460 rows=11572) (actual time=0.0221..5.58 rows=12024 loops=1)
                        -> Select #7 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (actual time=0.00133..0.00152 rows=1 loops=14)
                                -> Materialize  (cost=0.23..0.23 rows=1) (actual time=999e-6..999e-6 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=87.6e-6..125e-6 rows=1 loops=14)
                        -> Select #9 (subquery in projection; dependent)
                            -> Table scan on s  (cost=2.74..2.74 rows=1) (actual time=0.00105..0.00119 rows=1 loops=14)
                                -> Materialize  (cost=0.23..0.23 rows=1) (actual time=686e-6..686e-6 rows=1 loops=14)
                                    -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=74e-6..111e-6 rows=1 loops=14)

```

```sql
SELECT `next_seq` AS next_seq, `epoch` AS epoch FROM `__antelope_change_clock` WHERE `id` = 1 FOR UPDATE SKIP LOCKED
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_change_clock | const | PRIMARY | PRIMARY | 1 | 1 | 100 | NULL

EXPLAIN ANALYZE
-> Rows fetched before execution  (cost=0..0 rows=1) (actual time=268e-6..375e-6 rows=1 loops=1)

```

```sql
SELECT `id` AS id FROM `__antelope_changes` WHERE `seq` IS NULL ORDER BY `id` LIMIT 10000
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | __antelope_changes | ref | seq,tbl_seq | seq | 9 | 1 | 100 | Using where; Using index

EXPLAIN ANALYZE
-> Limit: 10000 row(s)  (cost=0.35 rows=1) (actual time=0.00542..0.00542 rows=0 loops=1)
    -> Filter: (__antelope_changes.seq is null)  (cost=0.35 rows=1) (actual time=0.00486..0.00486 rows=0 loops=1)
        -> Covering index lookup on __antelope_changes using seq (seq = NULL)  (cost=0.35 rows=1) (actual time=0.00442..0.00442 rows=0 loops=1)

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
1 | SIMPLE | __antelope_changes | index | seq,tbl_seq | tbl_seq | 267 | 11572 | 51.97 | Using where; Using index

EXPLAIN ANALYZE
-> Group (no aggregates)  (cost=2599 rows=2) (actual time=2.92..2.92 rows=1 loops=1)
    -> Filter: (__antelope_changes.seq > 6009)  (cost=1213 rows=6014) (actual time=1.19..2.6 rows=6014 loops=1)
        -> Covering index scan on __antelope_changes using tbl_seq  (cost=1213 rows=11572) (actual time=0.0495..1.77 rows=12024 loops=1)

```

</details>

<details><summary>pg 18, <code>feed:quiet:changes:bare</code>, before: @antelopejs/postgres 0.4.12</summary>

```sql
UPDATE "nested-bench"."notes" AS "w0" SET "label" = ($3::text) WHERE ("w0"."_instance", "w0"."_id") IN (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."label", "t0"."_extra" FROM "nested-bench"."notes" AS "t0" WHERE ("t0"."_instance" = ($1::text)) AND ("t0"."_id" = ($2::text))) AS "t1") AND (("w0"."label") IS DISTINCT FROM (($3::text)))
-- $1 = 'small', $2 = 'note-000000', $3 = 'write 1798015903511 8'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
ModifyTable on notes (actual rows=0 loops=1)
  -> Nested Loop (actual rows=1 loops=1)
    -> Index Scan using notes_pkey on notes (actual rows=1 loops=1)
      Index Cond: ((_instance = 'small'::text) AND (_id = 'note-000000'::text))
      Filter: (label IS DISTINCT FROM 'write 1798015903511 8'::text)
      Rows Removed by Filter: 0
    -> Index Scan using notes_pkey on notes (actual rows=1 loops=1)
      Index Cond: ((_instance = 'small'::text) AND (_id = 'note-000000'::text))
```

```sql
WITH "candidate" AS (
  SELECT "__antelope"."changes"."seq" AS "seq",
         "__antelope"."changes"."op" AS "op",
         "__antelope"."changes"."old_row" AS "old_row",
         "__antelope"."changes"."new_row" AS "new_row"
    FROM "__antelope"."changes"
   WHERE "__antelope"."changes"."schema_id" = $1 AND "__antelope"."changes"."table_id" = $2 AND "__antelope"."changes"."instance" = $3
     AND "__antelope"."changes"."seq" > $4::bigint
     AND NOT pg_visible_in_snapshot("__antelope"."changes"."txid", $5::pg_snapshot)
   ORDER BY "__antelope"."changes"."seq"
   LIMIT 256
),
"scanned" AS (
  SELECT "ev"."seq" AS "seq",
         "ev"."op" AS "op",
         (CASE WHEN "ev"."old_row" IS NOT NULL THEN "o"."value" END) AS "old",
         (CASE WHEN "ev"."new_row" IS NOT NULL THEN "n"."value" END) AS "new"
    FROM "candidate" AS "ev"
    LEFT JOIN LATERAL (SELECT jsonb_build_object('doc', (jsonb_strip_nulls(jsonb_build_object('_id', (CASE WHEN jsonb_typeof(("s"."r" -> '_id')) = 'string' THEN (("s"."r" -> '_id') #>> '{}') END), '_instance', NULLIF((CASE WHEN jsonb_typeof(("s"."r" -> '_instance')) = 'string' THEN (("s"."r" -> '_instance') #>> '{}') END), ''), 'label', (CASE WHEN jsonb_typeof(("s"."r" -> 'label')) = 'string' THEN (("s"."r" -> 'label') #>> '{}') END))) || COALESCE(NULLIF(("s"."r" -> '_extra'), 'null'::jsonb), '{}'::jsonb)), 'matched', TRUE) AS "value" FROM (SELECT "ev"."old_row" AS "r") AS "s") AS "o" ON true
    LEFT JOIN LATERAL (SELECT jsonb_build_object('doc', …(3053 chars)
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Result (actual rows=1 loops=1)
  -> Subquery Scan (actual rows=1 loops=1)
    -> Limit (actual rows=1 loops=1)
      -> Index Scan using changes_feed on changes (actual rows=1 loops=1)
        Index Cond: ((schema_id = 'nested-bench'::text) AND (table_id = 'notes'::text) AND (seq > '18035'::bigint))
        Filter: ((NOT pg_visible_in_snapshot(txid, '1417:1417:'::pg_snapshot)) AND (instance = 'small'::text))
        Rows Removed by Filter: 0
  -> Seq Scan on changes_reaped (actual rows=1 loops=1)
    Filter: (postmaster_started_at = pg_postmaster_start_time())
    Rows Removed by Filter: 0
  -> Aggregate (actual rows=1 loops=1)
    -> CTE Scan (actual rows=1 loops=1)
  -> Aggregate (actual rows=1 loops=1)
    -> CTE Scan (actual rows=1 loops=1)
  -> Aggregate (actual rows=1 loops=1)
    -> Sort (actual rows=1 loops=1)
      Sort Key: x.seq
      Sort Method: quicksort
      -> CTE Scan (actual rows=1 loops=1)
        Filter: (COALESCE(((old ->> 'matched'::text))::boolean, false) OR COALESCE(((new ->> 'matched'::text))::boolean, false))
        Rows Removed by Filter: 0
  -> Seq Scan on changes_reaped (actual rows=1 loops=1)
```

</details>
