# pg 18: From a write to its event

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>feed:own:changes:bare</code>: declared index not used</summary>

```sql
UPDATE "nested-bench"."notes" AS "w0" SET "label" = ($1::text) WHERE ("w0"."_instance", "w0"."_id") IN (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."label", "t0"."_extra" FROM "nested-bench"."notes" AS "t0" WHERE ("t0"."_instance" = ($2::text)) AND ("t0"."_id" = ($3::text))) AS "t1") AND (NOT ("w0"."label" IS NOT DISTINCT FROM ($1::text)))
-- $1 = 'write 1797986525527 7', $2 = 'small', $3 = 'note-000000'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
ModifyTable on notes (actual rows=0 loops=1)
  -> Nested Loop (actual rows=1 loops=1)
    -> Index Scan using notes_pkey on notes (actual rows=1 loops=1)
      Index Cond: ((_instance = 'small'::text) AND (_id = 'note-000000'::text))
      Filter: (label IS DISTINCT FROM 'write 1797986525527 7'::text)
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
  NULL::bigint AS newest_seq) AS c LEFT JOIN (SELECT "ev"."seq" AS seq, "ev"."op" AS op, CASE WHEN (COALESCE(CASE WHEN "ev"."old_row" IS NOT NULL THEN (SELECT TRUE AS "value" FROM (SELECT "ev"."old_row" AS "value") AS "s") END, FALSE) OR COALESCE(CASE WHEN "ev"."new_row" IS NOT NULL THEN (SELECT TRUE AS "value" FROM (SELECT "ev"."new_row" AS "value") AS "s") END, FALSE)) THEN CASE WHEN "ev"."old_row" IS NOT NULL THEN (SELECT (jsonb_build_object('doc', (jsonb_strip_nulls(jsonb_build_object('_id', (CASE WHEN jsonb_typeof(("s"."value" -> '_id')) = 'string' THEN (("s"."value" -> '_id') #>> '{}') END), '_instance', NULLIF((CASE WHEN jsonb_typeof(("s"."value" -> '_instance')) = 'string' THEN (("s"."value" -> '_instance') #>> '{}') END), ($1::text)), 'label', (CASE WHEN ("s"."value" @> '{}'::jsonb AND "s"."value" ?& array['label']::text[]) THEN (CASE WHEN jsonb_typeof(("s"."value" -> 'label')) = 'string' THEN (("s"."value" -> 'label') #>> '{}') END) EL …(3649 chars)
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
      -> Result (actual rows=1 loops=1)
      -> Result (actual rows=0 loops=0)
      -> Result (actual rows=1 loops=1)
      -> Result (actual rows=0 loops=0)
      -> Index Scan using changes_feed on changes (actual rows=1 loops=1)
        Index Cond: ((schema_id = 'nested-bench'::text) AND (table_id = 'notes'::text) AND (seq > '6011'::bigint))
        Filter: ((NOT pg_visible_in_snapshot(txid, '1372:1372:'::pg_snapshot)) AND (instance = 'small'::text))
        Rows Removed by Filter: 0
        -> Result (actual rows=1 loops=1)
          -> Result (actual rows=1 loops=1)
        -> Result (actual rows=1 loops=1)
          -> Result (actual rows=1 loops=1)
```

</details>

<details><summary><code>feed:quiet:changes:bare</code>: declared index not used</summary>

```sql
UPDATE "nested-bench"."notes" AS "w0" SET "label" = ($1::text) WHERE ("w0"."_instance", "w0"."_id") IN (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."label", "t0"."_extra" FROM "nested-bench"."notes" AS "t0" WHERE ("t0"."_instance" = ($2::text)) AND ("t0"."_id" = ($3::text))) AS "t1") AND (NOT ("w0"."label" IS NOT DISTINCT FROM ($1::text)))
-- $1 = 'write 1797986546442 8', $2 = 'small', $3 = 'note-000000'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
ModifyTable on notes (actual rows=0 loops=1)
  -> Nested Loop (actual rows=1 loops=1)
    -> Index Scan using notes_pkey on notes (actual rows=1 loops=1)
      Index Cond: ((_instance = 'small'::text) AND (_id = 'note-000000'::text))
      Filter: (label IS DISTINCT FROM 'write 1797986546442 8'::text)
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
  NULL::bigint AS newest_seq) AS c LEFT JOIN (SELECT "ev"."seq" AS seq, "ev"."op" AS op, CASE WHEN (COALESCE(CASE WHEN "ev"."old_row" IS NOT NULL THEN (SELECT TRUE AS "value" FROM (SELECT "ev"."old_row" AS "value") AS "s") END, FALSE) OR COALESCE(CASE WHEN "ev"."new_row" IS NOT NULL THEN (SELECT TRUE AS "value" FROM (SELECT "ev"."new_row" AS "value") AS "s") END, FALSE)) THEN CASE WHEN "ev"."old_row" IS NOT NULL THEN (SELECT (jsonb_build_object('doc', (jsonb_strip_nulls(jsonb_build_object('_id', (CASE WHEN jsonb_typeof(("s"."value" -> '_id')) = 'string' THEN (("s"."value" -> '_id') #>> '{}') END), '_instance', NULLIF((CASE WHEN jsonb_typeof(("s"."value" -> '_instance')) = 'string' THEN (("s"."value" -> '_instance') #>> '{}') END), ($1::text)), 'label', (CASE WHEN ("s"."value" @> '{}'::jsonb AND "s"."value" ?& array['label']::text[]) THEN (CASE WHEN jsonb_typeof(("s"."value" -> 'label')) = 'string' THEN (("s"."value" -> 'label') #>> '{}') END) EL …(3650 chars)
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
      -> Result (actual rows=1 loops=1)
      -> Result (actual rows=0 loops=0)
      -> Result (actual rows=1 loops=1)
      -> Result (actual rows=0 loops=0)
      -> Index Scan using changes_feed on changes (actual rows=1 loops=1)
        Index Cond: ((schema_id = 'nested-bench'::text) AND (table_id = 'notes'::text) AND (seq > '12019'::bigint))
        Filter: ((NOT pg_visible_in_snapshot(txid, '1383:1383:'::pg_snapshot)) AND (instance = 'small'::text))
        Rows Removed by Filter: 0
        -> Result (actual rows=1 loops=1)
          -> Result (actual rows=1 loops=1)
        -> Result (actual rows=1 loops=1)
          -> Result (actual rows=1 loops=1)
```

</details>
