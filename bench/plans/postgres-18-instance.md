# pg 18: The rows of one small instance, read across instances

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>instance:small:filter:bare</code>: declared index not used</summary>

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

<details><summary><code>instance:small:getAll:bare</code>: declared index not used</summary>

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
