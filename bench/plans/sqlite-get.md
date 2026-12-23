# SQLite: Rows by id or by an indexed title

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>get:id:get:bare</code>: declared index not used</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') AND ("t0"."_id" = 'book-054321')
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=? AND _id=?)
```

</details>

<details><summary><code>get:title:getAll:indexed</code>: declared index titleFr</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_indexed" AS "t0" WHERE ("t0"."_instance" = 'bench') AND (CAST(CASE WHEN json_type("t0"."title", '$."fr"') = 'text' THEN json_extract("t0"."title", '$."fr"') END AS TEXT) IN ('titre 000000', 'titre 007919', 'titre 015838', 'titre 023757', 'titre 031676', 'titre 039595', 'titre 047514', 'titre 055433', 'titre 063352', 'titre 071271', 'titre 079190', 'titre 087109', 'titre 095028', 'titre 002947', 'titre 010866', 'titre 018785', 'titre 026704', 'titre 034623', 'titre 042542', 'titre 050461'))
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX nested-bench__books_indexed__titleFr (_instance=? AND <expr>=?)
```

</details>
