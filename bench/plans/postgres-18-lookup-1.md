# pg 18: Lookup from a page of 20 rows

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>lookup:title:path:bare</code>: declared index not used</summary>

```sql
SELECT ((jsonb_strip_nulls(jsonb_build_object('_id', "t0"."_id", '_instance', NULLIF("t0"."_instance", ($1::text)), 'rating', "t0"."rating", 'bookTitle', "t0"."bookTitle", 'bookHeading', "t0"."bookHeading")) || COALESCE("t0"."_extra", '{}'::jsonb)) || jsonb_build_object('bookTitle', "t2"."value")) AS "value" FROM "nested-bench"."reviews" AS "t0" LEFT JOIN LATERAL (SELECT (jsonb_strip_nulls(jsonb_build_object('_id', "t1"."_id", '_instance', NULLIF("t1"."_instance", ($2::text)), 'category', "t1"."category")) || (CASE WHEN "t1"."title" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title', "t1"."title") END) || COALESCE("t1"."_extra", '{}'::jsonb)) AS "value" FROM "nested-bench"."books_bare" AS "t1" WHERE ("t1"."_instance" = ($3::text)) AND ((CASE WHEN jsonb_typeof(("t1"."title" -> 'fr')) = 'string' THEN (("t1"."title" -> 'fr') #>> '{}') END) = "t0"."bookTitle") LIMIT $4) AS "t2" ON true WHERE ("t0"."_instance" = ($5::text)) LIMIT $6 OFFSET $7
-- $1 = '', $2 = '', $3 = 'bench', $4 = '1', $5 = 'bench', $6 = '20', $7 = '0'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Limit (actual rows=20 loops=1)
  -> Nested Loop (actual rows=20 loops=1)
    -> Seq Scan on reviews (actual rows=20 loops=1)
      Filter: (_instance = 'bench'::text)
      Rows Removed by Filter: 0
    -> Limit (actual rows=1 loops=20)
      -> Seq Scan on books_bare (actual rows=1 loops=20)
        Filter: ((_instance = 'bench'::text) AND (CASE WHEN (jsonb_typeof((title -> 'fr'::text)) = 'string'::text) THEN ((title -> 'fr'::text) #>> '{}'::text[])…
        Rows Removed by Filter: 47590
```

</details>

<details><summary><code>lookup:title:path:indexed</code>: declared index titleFr</summary>

```sql
SELECT ((jsonb_strip_nulls(jsonb_build_object('_id', "t0"."_id", '_instance', NULLIF("t0"."_instance", ($1::text)), 'rating', "t0"."rating", 'bookTitle', "t0"."bookTitle", 'bookHeading', "t0"."bookHeading")) || COALESCE("t0"."_extra", '{}'::jsonb)) || jsonb_build_object('bookTitle', "t2"."value")) AS "value" FROM "nested-bench"."reviews" AS "t0" LEFT JOIN LATERAL (SELECT (jsonb_strip_nulls(jsonb_build_object('_id', "t1"."_id", '_instance', NULLIF("t1"."_instance", ($2::text)), 'category', "t1"."category")) || (CASE WHEN "t1"."title" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title', "t1"."title") END) || COALESCE("t1"."_extra", '{}'::jsonb)) AS "value" FROM "nested-bench"."books_indexed" AS "t1" WHERE ("t1"."_instance" = ($3::text)) AND ((CASE WHEN jsonb_typeof(("t1"."title" -> 'fr')) = 'string' THEN (("t1"."title" -> 'fr') #>> '{}') END) = "t0"."bookTitle") LIMIT $4) AS "t2" ON true WHERE ("t0"."_instance" = ($5::text)) LIMIT $6 OFFSET $7
-- $1 = '', $2 = '', $3 = 'bench', $4 = '1', $5 = 'bench', $6 = '20', $7 = '0'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Limit (actual rows=20 loops=1)
  -> Nested Loop (actual rows=20 loops=1)
    -> Seq Scan on reviews (actual rows=20 loops=1)
      Filter: (_instance = 'bench'::text)
      Rows Removed by Filter: 0
    -> Limit (actual rows=1 loops=20)
      -> Index Scan using books_indexed_titleFr on books_indexed (actual rows=1 loops=20)
        Index Cond: ((_instance = 'bench'::text) AND (CASE WHEN (jsonb_typeof((title -> 'fr'::text)) = 'string'::text) THEN ((title -> 'fr'::text) #>> '{}'::tex…
```

</details>

<details><summary><code>lookup:title:keys:bare</code>: declared index not used</summary>

```sql
SELECT jsonb_build_object('review', (jsonb_strip_nulls(jsonb_build_object('_id', "t1"."_id", '_instance', NULLIF("t1"."_instance", ($1::text)), 'rating', "t1"."rating", 'bookTitle', "t1"."bookTitle", 'bookHeading', "t1"."bookHeading")) || COALESCE("t1"."_extra", '{}'::jsonb)), 'book', (jsonb_strip_nulls(jsonb_build_object('_id', "t2"."_id", '_instance', NULLIF("t2"."_instance", ($2::text)), 'category', "t2"."category")) || (CASE WHEN "t2"."title" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title', "t2"."title") END) || COALESCE("t2"."_extra", '{}'::jsonb))) AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench"."reviews" AS "t0" WHERE ("t0"."_instance" = ($3::text)) LIMIT $4 OFFSET $5) AS "t1" JOIN "nested-bench"."books_bare" AS "t2" ON (("t2"."_instance" = ($6::text)) AND (((CASE WHEN jsonb_typeof(("t2"."title" -> 'fr')) = 'string' THEN (("t2"."title" -> 'fr') #>> '{}') END) = "t1"."bookTitle")))
-- $1 = '', $2 = '', $3 = 'bench', $4 = '20', $5 = '0', $6 = 'bench'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Hash Join (actual rows=20 loops=1)
  Hash Cond: (CASE WHEN (jsonb_typeof((t2.title -> 'fr'::text)) = 'string'::text) THEN ((t2.title -> 'fr'::text) #>> '{}'::text[]) ELSE NULL::text END = t0."boo…
  -> Seq Scan on books_bare (actual rows=100000 loops=1)
    Filter: (_instance = 'bench'::text)
    Rows Removed by Filter: 100
  -> Hash (actual rows=20 loops=1)
    -> Limit (actual rows=20 loops=1)
      -> Seq Scan on reviews (actual rows=20 loops=1)
        Filter: (_instance = 'bench'::text)
        Rows Removed by Filter: 0
```

</details>

<details><summary><code>lookup:title:keys:indexed</code>: declared index titleFr</summary>

```sql
SELECT jsonb_build_object('review', (jsonb_strip_nulls(jsonb_build_object('_id', "t1"."_id", '_instance', NULLIF("t1"."_instance", ($1::text)), 'rating', "t1"."rating", 'bookTitle', "t1"."bookTitle", 'bookHeading', "t1"."bookHeading")) || COALESCE("t1"."_extra", '{}'::jsonb)), 'book', (jsonb_strip_nulls(jsonb_build_object('_id', "t2"."_id", '_instance', NULLIF("t2"."_instance", ($2::text)), 'category', "t2"."category")) || (CASE WHEN "t2"."title" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title', "t2"."title") END) || COALESCE("t2"."_extra", '{}'::jsonb))) AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench"."reviews" AS "t0" WHERE ("t0"."_instance" = ($3::text)) LIMIT $4 OFFSET $5) AS "t1" JOIN "nested-bench"."books_indexed" AS "t2" ON (("t2"."_instance" = ($6::text)) AND (((CASE WHEN jsonb_typeof(("t2"."title" -> 'fr')) = 'string' THEN (("t2"."title" -> 'fr') #>> '{}') END) = "t1"."bookTitle")))
-- $1 = '', $2 = '', $3 = 'bench', $4 = '20', $5 = '0', $6 = 'bench'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Nested Loop (actual rows=20 loops=1)
  -> Limit (actual rows=20 loops=1)
    -> Seq Scan on reviews (actual rows=20 loops=1)
      Filter: (_instance = 'bench'::text)
      Rows Removed by Filter: 0
  -> Index Scan using books_indexed_titleFr on books_indexed (actual rows=1 loops=20)
    Index Cond: ((_instance = 'bench'::text) AND (CASE WHEN (jsonb_typeof((title -> 'fr'::text)) = 'string'::text) THEN ((title -> 'fr'::text) #>> '{}'::text[])…
```

</details>

<details><summary><code>lookup:heading:path:bare</code>: declared index not used</summary>

```sql
SELECT ((jsonb_strip_nulls(jsonb_build_object('_id', "t0"."_id", '_instance', NULLIF("t0"."_instance", ($1::text)), 'rating', "t0"."rating", 'bookTitle', "t0"."bookTitle", 'bookHeading', "t0"."bookHeading")) || COALESCE("t0"."_extra", '{}'::jsonb)) || jsonb_build_object('bookHeading', "t2"."value")) AS "value" FROM "nested-bench"."reviews" AS "t0" LEFT JOIN LATERAL (SELECT (jsonb_strip_nulls(jsonb_build_object('_id', "t1"."_id", '_instance', NULLIF("t1"."_instance", ($2::text)), 'category', "t1"."category")) || (CASE WHEN "t1"."title" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title', "t1"."title") END) || COALESCE("t1"."_extra", '{}'::jsonb)) AS "value" FROM "nested-bench"."books_bare" AS "t1" WHERE ("t1"."_instance" = ($3::text)) AND ((CASE WHEN jsonb_typeof((((("t1"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr')) = 'string' THEN ((((("t1"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr') #>> '{}') END) = "t0"."bookHeading") LIMIT $4) AS "t2" ON true WHERE ("t0"."_instance" = ($5::text)) LIMIT $6 OFFSET $7
-- $1 = '', $2 = '', $3 = 'bench', $4 = '1', $5 = 'bench', $6 = '20', $7 = '0'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Limit (actual rows=20 loops=1)
  -> Nested Loop (actual rows=20 loops=1)
    -> Seq Scan on reviews (actual rows=20 loops=1)
      Filter: (_instance = 'bench'::text)
      Rows Removed by Filter: 0
    -> Limit (actual rows=1 loops=20)
      -> Seq Scan on books_bare (actual rows=1 loops=20)
        Filter: ((_instance = 'bench'::text) AND (CASE WHEN (jsonb_typeof(((((_extra -> '_internal'::text) -> 'data'::text) -> 'title'::text) -> 'fr'::text)) = …
        Rows Removed by Filter: 47534
```

</details>

<details><summary><code>lookup:heading:path:indexed</code>: declared index not used</summary>

```sql
SELECT ((jsonb_strip_nulls(jsonb_build_object('_id', "t0"."_id", '_instance', NULLIF("t0"."_instance", ($1::text)), 'rating', "t0"."rating", 'bookTitle', "t0"."bookTitle", 'bookHeading', "t0"."bookHeading")) || COALESCE("t0"."_extra", '{}'::jsonb)) || jsonb_build_object('bookHeading', "t2"."value")) AS "value" FROM "nested-bench"."reviews" AS "t0" LEFT JOIN LATERAL (SELECT (jsonb_strip_nulls(jsonb_build_object('_id', "t1"."_id", '_instance', NULLIF("t1"."_instance", ($2::text)), 'category', "t1"."category")) || (CASE WHEN "t1"."title" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title', "t1"."title") END) || COALESCE("t1"."_extra", '{}'::jsonb)) AS "value" FROM "nested-bench"."books_indexed" AS "t1" WHERE ("t1"."_instance" = ($3::text)) AND ((CASE WHEN jsonb_typeof((((("t1"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr')) = 'string' THEN ((((("t1"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr') #>> '{}') END) = "t0"."bookHeading") LIMIT $4) AS "t2" ON true WHERE ("t0"."_instance" = ($5::text)) LIMIT $6 OFFSET $7
-- $1 = '', $2 = '', $3 = 'bench', $4 = '1', $5 = 'bench', $6 = '20', $7 = '0'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Limit (actual rows=20 loops=1)
  -> Nested Loop (actual rows=20 loops=1)
    -> Seq Scan on reviews (actual rows=20 loops=1)
      Filter: (_instance = 'bench'::text)
      Rows Removed by Filter: 0
    -> Limit (actual rows=1 loops=20)
      -> Seq Scan on books_indexed (actual rows=1 loops=20)
        Filter: ((_instance = 'bench'::text) AND (CASE WHEN (jsonb_typeof(((((_extra -> '_internal'::text) -> 'data'::text) -> 'title'::text) -> 'fr'::text)) = …
        Rows Removed by Filter: 47434
```

</details>

<details><summary><code>lookup:heading:keys:bare</code>: declared index not used</summary>

```sql
SELECT jsonb_build_object('review', (jsonb_strip_nulls(jsonb_build_object('_id', "t1"."_id", '_instance', NULLIF("t1"."_instance", ($1::text)), 'rating', "t1"."rating", 'bookTitle', "t1"."bookTitle", 'bookHeading', "t1"."bookHeading")) || COALESCE("t1"."_extra", '{}'::jsonb)), 'book', (jsonb_strip_nulls(jsonb_build_object('_id', "t2"."_id", '_instance', NULLIF("t2"."_instance", ($2::text)), 'category', "t2"."category")) || (CASE WHEN "t2"."title" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title', "t2"."title") END) || COALESCE("t2"."_extra", '{}'::jsonb))) AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench"."reviews" AS "t0" WHERE ("t0"."_instance" = ($3::text)) LIMIT $4 OFFSET $5) AS "t1" JOIN "nested-bench"."books_bare" AS "t2" ON (("t2"."_instance" = ($6::text)) AND (((CASE WHEN jsonb_typeof((((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr')) = 'string' THEN ((((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr') #>> '{}') END) = "t1"."bookHeading")))
-- $1 = '', $2 = '', $3 = 'bench', $4 = '20', $5 = '0', $6 = 'bench'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Hash Join (actual rows=20 loops=1)
  Hash Cond: (CASE WHEN (jsonb_typeof(((((t2._extra -> '_internal'::text) -> 'data'::text) -> 'title'::text) -> 'fr'::text)) = 'string'::text) THEN (((((t2._ext…
  -> Seq Scan on books_bare (actual rows=100000 loops=1)
    Filter: (_instance = 'bench'::text)
    Rows Removed by Filter: 100
  -> Hash (actual rows=20 loops=1)
    -> Limit (actual rows=20 loops=1)
      -> Seq Scan on reviews (actual rows=20 loops=1)
        Filter: (_instance = 'bench'::text)
        Rows Removed by Filter: 0
```

</details>

<details><summary><code>lookup:heading:keys:indexed</code>: declared index not used</summary>

```sql
SELECT jsonb_build_object('review', (jsonb_strip_nulls(jsonb_build_object('_id', "t1"."_id", '_instance', NULLIF("t1"."_instance", ($1::text)), 'rating', "t1"."rating", 'bookTitle', "t1"."bookTitle", 'bookHeading', "t1"."bookHeading")) || COALESCE("t1"."_extra", '{}'::jsonb)), 'book', (jsonb_strip_nulls(jsonb_build_object('_id', "t2"."_id", '_instance', NULLIF("t2"."_instance", ($2::text)), 'category', "t2"."category")) || (CASE WHEN "t2"."title" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title', "t2"."title") END) || COALESCE("t2"."_extra", '{}'::jsonb))) AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench"."reviews" AS "t0" WHERE ("t0"."_instance" = ($3::text)) LIMIT $4 OFFSET $5) AS "t1" JOIN "nested-bench"."books_indexed" AS "t2" ON (("t2"."_instance" = ($6::text)) AND (((CASE WHEN jsonb_typeof((((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr')) = 'string' THEN ((((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr') #>> '{}') END) = "t1"."bookHeading")))
-- $1 = '', $2 = '', $3 = 'bench', $4 = '20', $5 = '0', $6 = 'bench'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Hash Join (actual rows=20 loops=1)
  Hash Cond: (CASE WHEN (jsonb_typeof(((((t2._extra -> '_internal'::text) -> 'data'::text) -> 'title'::text) -> 'fr'::text)) = 'string'::text) THEN (((((t2._ext…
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

<details><summary><code>lookup:heading:decorators:bare</code>: declared index not used</summary>

```sql
SELECT jsonb_build_object('review', (jsonb_strip_nulls(jsonb_build_object('_id', "t1"."_id", '_instance', NULLIF("t1"."_instance", ($1::text)), 'rating', "t1"."rating", 'bookTitle', "t1"."bookTitle", 'bookHeading', "t1"."bookHeading")) || COALESCE("t1"."_extra", '{}'::jsonb)), 'book', (jsonb_strip_nulls(jsonb_build_object('_id', "t2"."_id", '_instance', NULLIF("t2"."_instance", ($2::text)), 'category', "t2"."category")) || (CASE WHEN "t2"."title" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('title', "t2"."title") END) || COALESCE("t2"."_extra", '{}'::jsonb))) AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench"."reviews" AS "t0" WHERE ("t0"."_instance" = ($3::text)) LIMIT $4 OFFSET $5) AS "t1" JOIN "nested-bench"."books_bare" AS "t2" ON (("t2"."_instance" = ($6::text)) AND (((CASE WHEN jsonb_typeof(COALESCE(NULLIF((((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr'), 'null'::jsonb), (((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'en'))) = 'string' THEN (COALESCE(NULLIF((((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'fr'), 'null'::jsonb), (((("t2"."_extra" -> '_internal') -> 'data') -> 'title') -> 'en')) #>> '{}') END) = "t1"."bookHeading")))
-- $1 = '', $2 = '', $3 = 'bench', $4 = '20', $5 = '0', $6 = 'bench'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Hash Join (actual rows=20 loops=1)
  Hash Cond: (CASE WHEN (jsonb_typeof(COALESCE(NULLIF(((((t2._extra -> '_internal'::text) -> 'data'::text) -> 'title'::text) -> 'fr'::text), 'null'::jsonb), (((…
  -> Seq Scan on books_bare (actual rows=100000 loops=1)
    Filter: (_instance = 'bench'::text)
    Rows Removed by Filter: 100
  -> Hash (actual rows=20 loops=1)
    -> Limit (actual rows=20 loops=1)
      -> Seq Scan on reviews (actual rows=20 loops=1)
        Filter: (_instance = 'bench'::text)
        Rows Removed by Filter: 0
```

</details>
