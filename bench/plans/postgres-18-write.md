# pg 18: Writes

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>write:one:update:bare</code>: declared index not used</summary>

```sql
UPDATE "nested-bench"."reviews" AS "w0" SET "rating" = ($1::double precision) WHERE ("w0"."_instance", "w0"."_id") IN (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench"."reviews" AS "t0" WHERE ("t0"."_instance" = ($2::text)) AND ("t0"."_id" = ($3::text))) AS "t1") AND (NOT ("w0"."rating" IS NOT DISTINCT FROM ($1::double precision)))
-- $1 = '5', $2 = 'bench', $3 = 'review-054321'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
ModifyTable on reviews (actual rows=0 loops=1)
  -> Nested Loop (actual rows=1 loops=1)
    -> Index Scan using reviews_pkey on reviews (actual rows=1 loops=1)
      Index Cond: ((_instance = 'bench'::text) AND (_id = 'review-054321'::text))
      Filter: (rating IS DISTINCT FROM '5'::double precision)
      Rows Removed by Filter: 0
    -> Index Scan using reviews_pkey on reviews (actual rows=1 loops=1)
      Index Cond: ((_instance = 'bench'::text) AND (_id = 'review-054321'::text))
```

</details>

<details><summary><code>write:hundred:insert:bare</code>: declared index not used</summary>

```sql
INSERT INTO "nested-bench"."reviews" ("_id", "_instance", "rating", "bookTitle", "bookHeading", "_extra") VALUES (($1::text), ($2::text), ($3::double precision), ($4::text), ($5::text), '{}'::jsonb), (($6::text), ($2::text), ($7::double precision), ($8::text), ($9::text), '{}'::jsonb), (($10::text), ($2::text), ($11::double precision), ($12::text), ($13::text), '{}'::jsonb), (($14::text), ($2::text), ($15::double precision), ($16::text), ($17::text), '{}'::jsonb), (($18::text), ($2::text), ($19::double precision), ($20::text), ($21::text), '{}'::jsonb), (($22::text), ($2::text), ($23::double precision), ($24::text), ($25::text), '{}'::jsonb), (($26::text), ($2::text), ($27::double precision), ($28::text), ($29::text), '{}'::jsonb), (($30::text), ($2::text), ($31::double precision), ($32::text), ($33::text), '{}'::jsonb), (($34::text), ($2::text), ($35::double precision), ($36::text), ($37::text), '{}'::jsonb), (($38::text), ($2::text), ($39::double precision), ($40::text), ($41::text), '{}'::jsonb), (($42::text), ($2::text), ($43::double precision), ($44::text), ($45::text), '{}'::jsonb), (($46::text), ($2::text), ($47::double precision), ($48::text), ($49::text), '{}'::jsonb), (($50::text), ($2::text), ($51::double precision), ($52::text), ($53::text), '{}'::jsonb), (($54::text), ($2::text), ($55::double precision), ($56::text), ($57::text), '{}'::jsonb), (($58::text), ($2::text), ($59::double precision), ($60::text), ($61::text), '{}'::jsonb), (($62::text), ($2::text), ($63 …(18105 chars)
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
ModifyTable on reviews (actual rows=0 loops=1)
  -> Values Scan (actual rows=100 loops=1)
```

```sql
DELETE FROM "nested-bench"."reviews" AS "w0" WHERE ("w0"."_instance", "w0"."_id") IN (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench"."reviews" AS "t0" WHERE ("t0"."_instance" = ($1::text)) AND ("t0"."_id" IN (($2::text), ($3::text), ($4::text), ($5::text), ($6::text), ($7::text), ($8::text), ($9::text), ($10::text), ($11::text), ($12::text), ($13::text), ($14::text), ($15::text), ($16::text), ($17::text), ($18::text), ($19::text), ($20::text), ($21::text), ($22::text), ($23::text), ($24::text), ($25::text), ($26::text), ($27::text), ($28::text), ($29::text), ($30::text), ($31::text), ($32::text), ($33::text), ($34::text), ($35::text), ($36::text), ($37::text), ($38::text), ($39::text), ($40::text), ($41::text), ($42::text), ($43::text), ($44::text), ($45::text), ($46::text), ($47::text), ($48::text), ($49::text), ($50::text), ($51::text), ($52::text), ($53::text), ($54::text), ($55::text), ($56::text), ($57::text), ($58::text), ($59::text), ($60::text), ($61::text), ($62::text), ($63::text), ($64::text), ($65::text), ($66::text), ($67::text), ($68::text), ($69::text), ($70::text), ($71::text), ($72::text), ($73::text), ($74::text), ($75::text), ($76::text), ($77::text), ($78::text), ($79::text), ($80::text), ($81::text), ($82::text), ($83::text), ($84::text), ($85::text), ($86::text), ($87::text), ($88::text), ($89::t …(4252 chars)
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
ModifyTable on reviews (actual rows=0 loops=1)
  -> Result (actual rows=1 loops=1)
  -> Result (actual rows=100 loops=1)
    -> Nested Loop (actual rows=100 loops=1)
      -> Index Scan using reviews_pkey on reviews (actual rows=100 loops=1)
        Index Cond: ((_instance = 'bench'::text) AND (_id = ANY ('{review-extra-0,review-extra-1,review-extra-2,review-extra-3,review-extra-4,review-extra-5,rev…
      -> Index Scan using reviews_pkey on reviews (actual rows=1 loops=100)
        Index Cond: ((_instance = 'bench'::text) AND (_id = t0._id))
```

</details>
