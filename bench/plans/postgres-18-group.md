# pg 18: Count of the books of each category

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>group:category:field:bare</code>: declared index not used</summary>

```sql
SELECT jsonb_build_object('category', "t0"."category", 'books', ((COUNT((CASE WHEN ("t0"."category" IS NULL OR true) THEN 1 END)))::double precision)) AS "value" FROM "nested-bench"."books_bare" AS "t0" WHERE ("t0"."_instance" = ($1::text)) GROUP BY "t0"."category"
-- $1 = 'bench'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Aggregate (actual rows=40 loops=1)
  -> Gather Merge (actual rows=120 loops=1)
    -> Sort (actual rows=40 loops=3)
      Sort Key: category
      Sort Method: quicksort
      -> Aggregate (actual rows=40 loops=3)
        -> Seq Scan on books_bare (actual rows=33333.33 loops=3)
          Filter: (_instance = 'bench'::text)
          Rows Removed by Filter: 33
```

</details>

<details><summary><code>group:category:mapped:bare</code>: declared index not used</summary>

```sql
SELECT jsonb_build_object('category', "t1"."c0", 'books', ((COUNT((CASE WHEN ("t1"."c0" IS NULL OR true) THEN 1 END)))::double precision)) AS "value" FROM (SELECT "t0"."category" AS "c0", (CASE WHEN jsonb_typeof(("t0"."title" -> 'fr')) = 'string' THEN (("t0"."title" -> 'fr') #>> '{}') END) AS "c1" FROM "nested-bench"."books_bare" AS "t0" WHERE ("t0"."_instance" = ($1::text)) OFFSET 0) AS "t1" GROUP BY "t1"."c0"
-- $1 = 'bench'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Aggregate (actual rows=40 loops=1)
  -> Seq Scan on books_bare (actual rows=100000 loops=1)
    Filter: (_instance = 'bench'::text)
    Rows Removed by Filter: 100
```

</details>

<details><summary><code>group:half:filtered:bare</code>: declared index not used</summary>

```sql
SELECT jsonb_build_object('category', "t0"."category", 'books', ((COUNT((CASE WHEN ("t0"."category" IS NULL OR true) THEN 1 END)) FILTER (WHERE (("t0"."_id" < ($1::text)))))::double precision)) AS "value" FROM "nested-bench"."books_bare" AS "t0" WHERE ("t0"."_instance" = ($2::text)) GROUP BY "t0"."category"
-- $1 = 'book-050000', $2 = 'bench'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Aggregate (actual rows=40 loops=1)
  -> Gather Merge (actual rows=120 loops=1)
    -> Sort (actual rows=40 loops=3)
      Sort Key: category
      Sort Method: quicksort
      -> Aggregate (actual rows=40 loops=3)
        -> Seq Scan on books_bare (actual rows=33333.33 loops=3)
          Filter: (_instance = 'bench'::text)
          Rows Removed by Filter: 33
```

</details>
