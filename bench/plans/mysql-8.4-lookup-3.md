# 8.4: Lookup from a page of 20 rows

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
-> Limit: 20 row(s)  (cost=140116 rows=20) (actual time=0.68..3.82 rows=20 loops=1)
    -> Nested loop left join  (cost=140116 rows=99188) (actual time=0.68..3.82 rows=20 loops=1)
        -> Invalidate materialized tables (row from t0)  (cost=4969 rows=49594) (actual time=0.00845..0.0262 rows=20 loops=1)
            -> Index lookup on t0 using PRIMARY (_instance='bench')  (cost=4969 rows=49594) (actual time=0.00797..0.0236 rows=20 loops=1)
        -> Table scan on t4  (cost=2.53..2.53 rows=1) (actual time=0.189..0.189 rows=1 loops=20)
            -> Materialize (invalidate on row from t0)  (cost=2.7..2.7 rows=2) (actual time=0.188..0.188 rows=1 loops=20)
                -> Aggregate: json_objectagg(lpad(t3._row,20,'0'),t3.`value`)  (cost=2.5..2.5 rows=1) (actual time=0.138..0.138 rows=1 loops=20)
                    -> Table scan on t3  (cost=2.5..2.5 rows=0) (actual time=0.119..0.12 rows=6 loops=20)
                        -> Materialize  (cost=0..0 rows=0) (actual time=0.119..0.119 rows=6 loops=20)
                            -> Window aggregate: row_number() OVER (ORDER BY t1._id )   (actual time=0.0927..0.0944 rows=6 loops=20)
                                -> Sort: t1._id  (actual time=0.0921..0.0925 rows=6 loops=20)
                                    -> Stream results  (cost=0.85 rows=2) (actual time=0.0246..0.0783 rows=6 loops=20)
                                        -> Nested loop inner join  (cost=0.85 rows=2) (actual time=0.0179..0.0433 rows=6 loops=20)
                                            -> Filter: (`<subquery4>`.`LEFT((CASE WHEN (JSON_TYPE(``t2``.``value``) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST…
                                                -> Table scan on <subquery4>  (cost=6.8..8.06 rows=2) (actual time=0.0125..0.0135 rows=6 loops=20)
                                                    -> Materialize with deduplication  (cost=5.54..5.54 rows=2) (actual time=0.0122..0.0122 rows=6 loops=20)
                                                        -> Filter: (left((case when (json_type(t2.`value`) = ('STRING' collate utf8mb4_bin)) then cast(json_unqu…
                                                            -> Nested loop inner join  (cost=5.34 rows=2) (actual time=0.00497..0.00641 rows=6 loops=20)
                                                                -> Table scan on t2_s  (cost=2.61..2.61 rows=1) (actual time=0.00203..0.00216 rows=1 loops=20)
                                                                    -> Materialize  (cost=0.1..0.1 rows=1) (actual time=0.00171..0.00171 rows=1 loops=20)
                                                                        -> Rows fetched before execution  (cost=0..0 rows=1) (actual time=81.8e-6..131e-6 rows=1…
                                                                -> Materialize table function  (cost=1.36 rows=2) (actual time=0.00256..0.00338 rows=6 loops=20)
                                            -> Filter: cast(json_quote(t1._id) as json) member of (t0.books)  (cost=0.35 rows=1) (actual time=0.00444..0.00456 r…
                                                -> Single-row index lookup on t1 using PRIMARY (_instance='bench', _id=`<subquery4>`.`LEFT((CASE WHEN (JSON_TYPE…

```

</details>
