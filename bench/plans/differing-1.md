# Plans that differ

The statements of both modules where one reaches a table through another scan or index than the other. Back to [RESULTS.md](../RESULTS.md).

<details><summary>pg 18, <code>instance:small:filter:bare</code>, before: @antelopejs/postgres 0.4.12</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench"."books_bare" AS "t0" WHERE ((NULLIF("t0"."_instance", '') = ($1::text)))
-- $1 = 'small'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Seq Scan on books_bare (actual rows=100 loops=1)
  Filter: (NULLIF(_instance, ''::text) = 'small'::text)
  Rows Removed by Filter: 100000
```

</details>

<details><summary>pg 18, <code>instance:small:filter:bare</code>, after</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench"."books_bare" AS "t0" WHERE (("t0"."_instance" > ($1::text) AND "t0"."_instance" = ($2::text) AND (NULLIF("t0"."_instance", ($1::text)) = ($2::text))))
-- $1 = '', $2 = 'small'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Index Scan using books_bare_pkey on books_bare (actual rows=100 loops=1)
  Index Cond: ((_instance > ''::text) AND (_instance = 'small'::text))
  Filter: (NULLIF(_instance, ''::text) = 'small'::text)
  Rows Removed by Filter: 0
```

</details>

<details><summary>pg 18, <code>instance:small:getAll:bare</code>, before: @antelopejs/postgres 0.4.12</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench"."books_bare" AS "t0" WHERE (NULLIF("t0"."_instance", '') IN (($1::text), ($2::text)))
-- $1 = '', $2 = 'small'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Seq Scan on books_bare (actual rows=100 loops=1)
  Filter: (NULLIF(_instance, ''::text) = ANY ('{"",small}'::text[]))
  Rows Removed by Filter: 100000
```

</details>

<details><summary>pg 18, <code>instance:small:getAll:bare</code>, after</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench"."books_bare" AS "t0" WHERE ("t0"."_instance" > ($1::text) AND "t0"."_instance" IN (($2::text), ($3::text)) AND NULLIF("t0"."_instance", ($1::text)) IN (($2::text), ($3::text)))
-- $1 = '', $2 = '', $3 = 'small'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Index Scan using books_bare_pkey on books_bare (actual rows=100 loops=1)
  Index Cond: ((_instance > ''::text) AND (_instance = ANY ('{"",small}'::text[])))
  Filter: (NULLIF(_instance, ''::text) = ANY ('{"",small}'::text[]))
  Rows Removed by Filter: 0
```

</details>

<details><summary>pg 18, <code>feed:own:changes:bare</code>, before: @antelopejs/postgres 0.4.12</summary>

```sql
UPDATE "nested-bench"."notes" AS "w0" SET "label" = ($3::text) WHERE ("w0"."_instance", "w0"."_id") IN (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."label", "t0"."_extra" FROM "nested-bench"."notes" AS "t0" WHERE ("t0"."_instance" = ($1::text)) AND ("t0"."_id" = ($2::text))) AS "t1") AND (("w0"."label") IS DISTINCT FROM (($3::text)))
-- $1 = 'small', $2 = 'note-000000', $3 = 'write 1798015883074 7'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
ModifyTable on notes (actual rows=0 loops=1)
  -> Nested Loop (actual rows=1 loops=1)
    -> Index Scan using notes_pkey on notes (actual rows=1 loops=1)
      Index Cond: ((_instance = 'small'::text) AND (_id = 'note-000000'::text))
      Filter: (label IS DISTINCT FROM 'write 1798015883074 7'::text)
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
        Index Cond: ((schema_id = 'nested-bench'::text) AND (table_id = 'notes'::text) AND (seq > '12027'::bigint))
        Filter: ((NOT pg_visible_in_snapshot(txid, '1406:1406:'::pg_snapshot)) AND (instance = 'small'::text))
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

<details><summary>pg 18, <code>feed:own:changes:bare</code>, after</summary>

```sql
UPDATE "nested-bench"."notes" AS "w0" SET "label" = ($1::text) WHERE ("w0"."_instance", "w0"."_id") IN (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."label", "t0"."_extra" FROM "nested-bench"."notes" AS "t0" WHERE ("t0"."_instance" = ($2::text)) AND ("t0"."_id" = ($3::text))) AS "t1") AND (NOT ("w0"."label" IS NOT DISTINCT FROM ($1::text)))
-- $1 = 'write 1798015820713 7', $2 = 'small', $3 = 'note-000000'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
ModifyTable on notes (actual rows=0 loops=1)
  -> Nested Loop (actual rows=1 loops=1)
    -> Index Scan using notes_pkey on notes (actual rows=1 loops=1)
      Index Cond: ((_instance = 'small'::text) AND (_id = 'note-000000'::text))
      Filter: (label IS DISTINCT FROM 'write 1798015820713 7'::text)
      Rows Removed by Filter: 0
    -> Index Scan using notes_pkey on notes (actual rows=1 loops=1)
      Index Cond: ((_instance = 'small'::text) AND (_id = 'note-000000'::text))
```

```sql
SELECT * FROM (SELECT pg_postmaster_start_time()::text AS started_at,
  (SELECT b."instance" FROM "__antelope"."changes" AS b WHERE b."seq" = 0) AS birth,
  (SELECT r."high_water" FROM "__antelope"."changes_reaped" AS r WHERE r."postmaster_started_at" = pg_postmaster_start_time()) AS high_water,
  (SELECT r.xmin::text FROM "__antelope"."changes_reaped" AS r) AS reaper_pass,
  pg_current_snapshot()::text AS snapshot,
  pg_snapshot_xmax(pg_current_snapshot())::text::bigint + age(pg_snapshot_xmax(pg_current_snapshot())::xid) AS next_xid,
  NULL::bigint AS newest_seq) AS c LEFT JOIN (SELECT "ev"."seq" AS seq, "ev"."op" AS op, CASE WHEN "ev"."old_row" IS NOT NULL THEN (SELECT (jsonb_build_object('doc', (jsonb_strip_nulls(jsonb_build_object('_id', (CASE WHEN jsonb_typeof(("s"."value" -> '_id')) = 'string' THEN (("s"."value" -> '_id') #>> '{}') END), '_instance', NULLIF((CASE WHEN jsonb_typeof(("s"."value" -> '_instance')) = 'string' THEN (("s"."value" -> '_instance') #>> '{}') END), ($1::text)), 'label', (CASE WHEN ("s"."value" @> '{}'::jsonb AND "s"."value" ?& array['label']::text[]) THEN (CASE WHEN jsonb_typeof(("s"."value" -> 'label')) = 'string' THEN (("s"."value" -> 'label') #>> '{}') END) ELSE (CASE WHEN jsonb_typeof((NULLIF(("s"."value" -> '_extra'), 'null'::jsonb) -> 'label')) = 'string' THEN ((NULLIF(("s"."value" -> '_extra'), 'null'::jsonb) -> 'label') #>> '{}') END) END))) || COALESCE(NULLIF(("s"."value" -> '_extra'), 'null'::jsonb), '{}'::jsonb)), 'matched', TRUE))::tex …(2893 chars)
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Sort (actual rows=1 loops=1)
  Sort Key: ev.seq
  Sort Method: quicksort
  -> Index Scan using changes_pkey on changes (actual rows=1 loops=1)
    Index Cond: (seq = 0)
  -> Seq Scan on changes_reaped (actual rows=1 loops=1)
    Filter: (postmaster_started_at = pg_postmaster_start_time())
    Rows Removed by Filter: 0
  -> Seq Scan on changes_reaped (actual rows=1 loops=1)
  -> Nested Loop (actual rows=1 loops=1)
    -> Result (actual rows=1 loops=1)
    -> Limit (actual rows=1 loops=1)
      -> Index Scan using changes_feed on changes (actual rows=1 loops=1)
        Index Cond: ((schema_id = 'nested-bench'::text) AND (table_id = 'notes'::text) AND (seq > '6012'::bigint))
        Filter: ((NOT pg_visible_in_snapshot(txid, '1371:1371:'::pg_snapshot)) AND (instance = 'small'::text))
        Rows Removed by Filter: 0
        -> Result (actual rows=1 loops=1)
        -> Result (actual rows=1 loops=1)
```

</details>
