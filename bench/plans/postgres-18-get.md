# pg 18: Rows by id or by an indexed title

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>get:id:get:bare</code>: declared index not used</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench"."books_bare" AS "t0" WHERE ("t0"."_instance" = ($1::text)) AND ("t0"."_id" = ($2::text))
-- $1 = 'bench', $2 = 'book-054321'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Index Scan using books_bare_pkey on books_bare (actual rows=1 loops=1)
  Index Cond: ((_instance = 'bench'::text) AND (_id = 'book-054321'::text))
```

</details>

<details><summary><code>get:title:getAll:indexed</code>: declared index titleFr</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench"."books_indexed" AS "t0" WHERE ("t0"."_instance" = ($1::text)) AND ((CASE WHEN jsonb_typeof(("t0"."title" -> 'fr')) = 'string' THEN (("t0"."title" -> 'fr') #>> '{}') END) IN (($2::text), ($3::text), ($4::text), ($5::text), ($6::text), ($7::text), ($8::text), ($9::text), ($10::text), ($11::text), ($12::text), ($13::text), ($14::text), ($15::text), ($16::text), ($17::text), ($18::text), ($19::text), ($20::text), ($21::text)))
-- $1 = 'bench', $2 = 'titre 000000', $3 = 'titre 007919', $4 = 'titre 015838', $5 = 'titre 023757', $6 = 'titre 031676', $7 = 'titre 039595', $8 = 'titre 047514', $9 = 'titre 055433', $10 = 'titre 063352', $11 = 'titre 071271', $12 = 'titre 079190', $13 = 'titre 087109', $14 = 'titre 095028', $15 = 'titre 002947', $16 = 'titre 010866', $17 = 'titre 018785', $18 = 'titre 026704', $19 = 'titre 034623', $20 = 'titre 042542', $21 = 'titre 050461'
```

```text
EXPLAIN (ANALYZE, TIMING OFF) through auto_explain
Index Scan using books_indexed_titleFr on books_indexed (actual rows=20 loops=1)
  Index Cond: ((_instance = 'bench'::text) AND (CASE WHEN (jsonb_typeof((title -> 'fr'::text)) = 'string'::text) THEN ((title -> 'fr'::text) #>> '{}'::text[]) E…
```

</details>
