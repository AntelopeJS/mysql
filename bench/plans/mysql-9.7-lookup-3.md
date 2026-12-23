# 9.7: Lookup from a page of 20 rows

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>lookup:ids:list:bare</code>: declared index not used</summary>

```sql
SELECT JSON_SET(JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', CAST(JSON_QUOTE(`t0`.`_id`) AS JSON), '_instance', CAST(JSON_QUOTE(NULLIF(`t0`.`_instance`, '')) AS JSON))), IF(`t0`.`books` IS NULL, JSON_OBJECT(), JSON_OBJECT('books', `t0`.`books`)), JSON_REMOVE(COALESCE(`t0`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."books"')), '$."books"', `t4`.`value`) AS `value` FROM `nested-bench__shelves` AS `t0` LEFT JOIN LATERAL ((SELECT COALESCE(JSON_EXTRACT(JSON_OBJECTAGG(LPAD(`t3`.`_row`, 20, '0'), `t3`.`value`), '$.*'), JSON_ARRAY()) AS `value` FROM (SELECT JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', CAST(JSON_QUOTE(`t1`.`_id`) AS JSON), '_instance', CAST(JSON_QUOTE(NULLIF(`t1`.`_instance`, '')) AS JSON), 'category', CAST(JSON_QUOTE(`t1`.`category`) AS JSON))), IF(`t1`.`title` IS NULL, JSON_OBJECT(), JSON_OBJECT('title', `t1`.`title`)), JSON_REMOVE(COALESCE(`t1`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."category"', '$."title"')) AS `value`, ROW_NUMBER() OVER (ORDER BY `t1`.`_id` ASC) AS `_row` FROM `nested-bench__books_bare` AS `t1` WHERE (`t1`.`_instance` = 'bench') AND (`t1`.`_id` IN (SELECT LEFT((CASE WHEN (JSON_TYPE(`t2`.`value`) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(`t2`.`value`) AS CHAR) END), 512) FROM (SELECT `ord`, `value` FROM (SELECT CAST((CASE WHEN (JSON_TYPE(`t0`.`books`) IN ('ARRAY' COLLATE utf8mb4_bin)) THEN `t0`.`books` WHEN (JSON_TYPE(`t0`.`books`) IN ('OBJECT' COLL …(1860 chars)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | t0 | ref | PRIMARY | PRIMARY | 514 | 49594 | 100 | Rematerialize (<derived2>)
1 | PRIMARY | <derived2> | ALL | NULL | NULL | NULL | 2 | 100 | Using where
2 | DEPENDENT DERIVED | <derived3> | ALL | NULL | NULL | NULL | 2 | 100 | NULL
3 | DEPENDENT DERIVED | <subquery4> | ALL | NULL | NULL | NULL | NULL | 100 | Using where; Using temporary; Using filesort
3 | DEPENDENT DERIVED | t1 | eq_ref | PRIMARY | PRIMARY | 2564 | 1 | 100 | Using where
4 | MATERIALIZED | <derived6> | ALL | NULL | NULL | NULL | 2 | 100 | NULL
4 | MATERIALIZED | t2 | ALL | NULL | NULL | NULL | 2 | 100 | Table function: json_table; Using temporary
6 | DEPENDENT DERIVED | NULL | NULL | NULL | NULL | NULL | NULL | NULL | No tables used

EXPLAIN ANALYZE
-> Limit: 20 row(s)  (cost=140116 rows=20) (actual time=0.325..3.99 rows=20 loops=1)
    -> Nested loop left join  (cost=140116 rows=99188) (actual time=0.324..3.99 rows=20 loops=1)
        -> Invalidate materialized tables (row from t0)  (cost=4969 rows=49594) (actual time=0.0135..0.0355 rows=20 loops=1)
            -> Index lookup on t0 using PRIMARY (_instance = 'bench')  (cost=4969 rows=49594) (actual time=0.0129..0.0329 rows=20 loops=1)
        -> Table scan on t4  (cost=2.53 rows=1) (actual time=0.197..0.197 rows=1 loops=20)
            -> Materialize (invalidate on row from t0)  (cost=-1e+12 rows=1) (actual time=0.196..0.196 rows=1 loops=20)
                -> Aggregate: json_objectagg(lpad(t3._row,20,'0'),t3.`value`)  (cost=2.5..2.5 rows=1) (actual time=0.135..0.136 rows=1 loops=20)
                    -> Table scan on t3  (cost=2.5..2.5 rows=0) (actual time=0.113..0.113 rows=6 loops=20)
                        -> Materialize  (cost=0..0 rows=0) (actual time=0.112..0.112 rows=6 loops=20)
                            -> Window aggregate: row_number() OVER (ORDER BY t1._id )   (actual time=0.104..0.107 rows=6 loops=20)
                                -> Sort: t1._id  (actual time=0.104..0.104 rows=6 loops=20)
                                    -> Stream results  (cost=0.85 rows=2) (actual time=0.0282..0.0895 rows=6 loops=20)
                                        -> Nested loop inner join  (cost=0.85 rows=2) (actual time=0.0199..0.0505 rows=6 loops=20)
                                            -> Filter: (`<subquery4>`.`LEFT((CASE WHEN (JSON_TYPE(``t2``.``value``) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST…
                                                -> Table scan on <subquery4>  (cost=7.19..8.45 rows=2) (actual time=0.0135..0.0147 rows=6 loops=20)
                                                    -> Materialize with deduplication  (cost=5.93..5.93 rows=2) (actual time=0.0132..0.0132 rows=6 loops=20)
                                                        -> Filter: (left((case when (json_type(t2.`value`) = ('STRING' collate utf8mb4_bin)) then cast(json_unqu…
                                                            -> Nested loop inner join  (cost=5.47 rows=2) (actual time=0.00551..0.00717 rows=6 loops=20)
                                                                -> Table scan on t2_s  (cost=2.74..2.74 rows=1) (actual time=0.00216..0.0023 rows=1 loops=20)
                                                                    -> Materialize  (cost=0.23..0.23 rows=1) (actual time=0.00185..0.00185 rows=1 loops=20)
                                                                        -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=111e-6..173e-6 rows=1 …
                                                                -> Materialize table function  (cost=1.36 rows=2) (actual time=0.00291..0.00387 rows=6 loops=20)
                                            -> Filter: cast(json_quote(t1._id) as json) member of (t0.books)  (cost=0.35 rows=1) (actual time=0.00537..0.00551 r…
                                                -> Single-row index lookup on t1 using PRIMARY (_instance = 'bench', _id = `<subquery4>`.`LEFT((CASE WHEN (JSON_…

```

</details>
