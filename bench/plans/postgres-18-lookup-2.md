# pg 18: Lookup from a page of 20 rows

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>lookup:heading:decorators:indexed</code>: declared index not used</summary>

```sql
SELECT jsonb_build_object('review', (jsonb_strip_nulls(jsonb_build_object('_id', "t1"."_id", '_instance', NULLIF("t1"."_instance", ($1::text)), 'rating', "t1"."rating", 'bookTitle', "t1"."bookTitle", 'bookHeading', "t1"."bookHeading")) || COALESCE("t1"."_extra", '{}'::jsonb)), 'book', (jsonb_strip_nulls(jsonb_build_object('_id', "t2"."_id", '_instance', NULLIF("t2"."_instance", ($2::text)), 'category', "t2"."category")) || (CASE WHEN "t2"."title" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title', "t2"."title") END) || COALESCE("t2"."_extra", '{}'::jsonb))) AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench"."reviews" AS "t0" WHERE ("t0"."_instance" = ($3::text)) LIMIT $4 OFFSET $5) AS "t1" JOIN "nested-bench"."books_indexed" AS "t2" ON (("t2"."_instance" = ($6::text)) AND (((CASE WHEN jsonb_typeof(COALESCE(NULLIF((((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr'), 'null'::jsonb), (((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'en'))) = 'string' THEN (COALESCE(NULLIF((((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr'), 'null'::jsonb), (((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'en')) #>> '{}') END) = "t1"."bookHeading")))
-- $1 = '', $2 = '', $3 = 'bench', $4 = '20', $5 = '0', $6 = 'bench'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Hash Join (actual rows=20 loops=1)
  Hash Cond: (CASE WHEN (jsonb_typeof(COALESCE(NULLIF(((((t2._extra -> '_internal'::text) -> 'data'::text) -> 'title'::text) -> 'fr'::text), 'null'::jsonb), (((…
  -> Seq Scan on books_indexed (actual rows=100000 loops=1)
    Filter: (_instance = 'bench'::text)
    Rows Removed by Filter: 0
  -> Hash (actual rows=20 loops=1)
    -> Limit (actual rows=20 loops=1)
      -> Seq Scan on reviews (actual rows=20 loops=1)
        Filter: (_instance = 'bench'::text)
        Rows Removed by Filter: 0
```

</details>

<details><summary><code>lookup:ids:list:bare</code>: declared index not used</summary>

```sql
SELECT ((jsonb_strip_nulls(jsonb_build_object('_id', "t0"."_id", '_instance', NULLIF("t0"."_instance", ($1::text)))) || (CASE WHEN "t0"."books" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('books', "t0"."books") END) || COALESCE("t0"."_extra", '{}'::jsonb)) || jsonb_build_object('books', "t4"."value")) AS "value" FROM "nested-bench"."shelves" AS "t0" LEFT JOIN LATERAL ((SELECT COALESCE(jsonb_agg("t3"."value" ORDER BY "t3"."_row"), '[]'::jsonb) AS "value" FROM (SELECT (jsonb_strip_nulls(jsonb_build_object('_id', "t1"."_id", '_instance', NULLIF("t1"."_instance", ($2::text)), 'category', "t1"."category")) || (CASE WHEN "t1"."title" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title', "t1"."title") END) || COALESCE("t1"."_extra", '{}'::jsonb)) AS "value", ROW_NUMBER() OVER (ORDER BY "t1"."_id" ASC) AS "_row" FROM "nested-bench"."books_bare" AS "t1" WHERE ("t1"."_instance" = ($3::text)) AND ("t1"."_id" = ANY (ARRAY(SELECT (CASE WHEN jsonb_typeof("t2"."value") = 'string' THEN ("t2"."value" #>> '{}') END) FROM jsonb_array_elements((CASE WHEN jsonb_typeof("t0"."books") = 'array' THEN "t0"."books" WHEN jsonb_typeof("t0"."books") = 'object' THEN '[]'::jsonb ELSE jsonb_build_array("t0"."books") END)) WITH ORDINALITY AS "t2"("value", "ord")))) AND ("t0"."books" @> to_jsonb("t1"."_id"))) AS "t3")) AS "t4" ON true WHERE ("t0"."_instance" = ($4::text)) LIMIT $5 OFFSET $6
-- $1 = '', $2 = '', $3 = 'bench', $4 = 'bench', $5 = '20', $6 = '0'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Limit (actual rows=20 loops=1)
  -> Nested Loop (actual rows=20 loops=1)
    -> Seq Scan on shelves (actual rows=20 loops=1)
      Filter: (_instance = 'bench'::text)
      Rows Removed by Filter: 0
    -> Memoize (actual rows=1 loops=20)
      -> Aggregate (actual rows=1 loops=20)
        -> Sort (actual rows=6 loops=20)
          Sort Key: t3._row
          Sort Method: quicksort
          -> Subquery Scan (actual rows=6 loops=20)
            -> WindowAgg (actual rows=6 loops=20)
              -> Function Scan (actual rows=6 loops=20)
              -> Index Scan using books_bare_pkey on books_bare (actual rows=6 loops=20)
                Index Cond: ((_instance = 'bench'::text) AND (_id = ANY ((InitPlan 1).col1)))
                Filter: (t0.books @> to_jsonb(_id))
                Rows Removed by Filter: 0
```

</details>
