# SQLite: Lookup from a page of 20 rows

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>lookup:title:path:bare</code>: declared index not used</summary>

```sql
SELECT json_set(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t0"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t0"."_instance", '')), 'null'), '') || COALESCE(',"rating":' || NULLIF(json_quote("t0"."rating"), 'null'), '') || COALESCE(',"bookTitle":' || NULLIF(json_quote("t0"."bookTitle"), 'null'), '') || COALESCE(',"bookHeading":' || NULLIF(json_quote("t0"."bookHeading"), 'null'), '') || (CASE WHEN COALESCE("t0"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t0"."_extra", '{}'), 2, length(COALESCE("t0"."_extra", '{}')) - 2) END)), 2) || '}'), '$."bookTitle"', json(COALESCE((SELECT ('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t1"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t1"."_instance", '')), 'null'), '') || COALESCE(',"category":' || NULLIF(json_quote("t1"."category"), 'null'), '') || COALESCE(',"title":' || "t1"."title", '') || (CASE WHEN COALESCE("t1"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t1"."_extra", '{}'), 2, length(COALESCE("t1"."_extra", '{}')) - 2) END)), 2) || '}') AS "value" FROM "nested-bench__books_bare" AS "t1" WHERE ("t1"."_instance" = 'bench') AND (CAST(CASE WHEN json_type("t1"."title", '$."fr"') = 'text' THEN json_extract("t1"."title", '$."fr"') END AS TEXT) = "t0"."bookTitle") LIMIT 1.0), 'null'))) AS "value" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=?)
CORRELATED SCALAR SUBQUERY 1
  SEARCH t1 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
```

</details>

<details><summary><code>lookup:title:path:indexed</code>: declared index titleFr</summary>

```sql
SELECT json_set(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t0"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t0"."_instance", '')), 'null'), '') || COALESCE(',"rating":' || NULLIF(json_quote("t0"."rating"), 'null'), '') || COALESCE(',"bookTitle":' || NULLIF(json_quote("t0"."bookTitle"), 'null'), '') || COALESCE(',"bookHeading":' || NULLIF(json_quote("t0"."bookHeading"), 'null'), '') || (CASE WHEN COALESCE("t0"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t0"."_extra", '{}'), 2, length(COALESCE("t0"."_extra", '{}')) - 2) END)), 2) || '}'), '$."bookTitle"', json(COALESCE((SELECT ('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t1"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t1"."_instance", '')), 'null'), '') || COALESCE(',"category":' || NULLIF(json_quote("t1"."category"), 'null'), '') || COALESCE(',"title":' || "t1"."title", '') || (CASE WHEN COALESCE("t1"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t1"."_extra", '{}'), 2, length(COALESCE("t1"."_extra", '{}')) - 2) END)), 2) || '}') AS "value" FROM "nested-bench__books_indexed" AS "t1" WHERE ("t1"."_instance" = 'bench') AND (CAST(CASE WHEN json_type("t1"."title", '$."fr"') = 'text' THEN json_extract("t1"."title", '$."fr"') END AS TEXT) = "t0"."bookTitle") LIMIT 1.0), 'null'))) AS "value" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=?)
CORRELATED SCALAR SUBQUERY 1
  SEARCH t1 USING INDEX nested-bench__books_indexed__titleFr (_instance=? AND <expr>=?)
```

</details>

<details><summary><code>lookup:title:keys:bare</code>: declared index not used</summary>

```sql
SELECT ('{"review":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t1"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t1"."_instance", '')), 'null'), '') || COALESCE(',"rating":' || NULLIF(json_quote("t1"."rating"), 'null'), '') || COALESCE(',"bookTitle":' || NULLIF(json_quote("t1"."bookTitle"), 'null'), '') || COALESCE(',"bookHeading":' || NULLIF(json_quote("t1"."bookHeading"), 'null'), '') || (CASE WHEN COALESCE("t1"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t1"."_extra", '{}'), 2, length(COALESCE("t1"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || ',"book":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t2"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t2"."_instance", '')), 'null'), '') || COALESCE(',"category":' || NULLIF(json_quote("t2"."category"), 'null'), '') || COALESCE(',"title":' || "t2"."title", '') || (CASE WHEN COALESCE("t2"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t2"."_extra", '{}'), 2, length(COALESCE("t2"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || '}') AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT 20.0 OFFSET 0.0) AS "t1" JOIN ((SELECT "t2"."_instance", "t2"."_id", CAST(CASE WHEN json_type("t2"."title", '$."fr"') = 'text' THEN json_extract("t2"."titl …(1775 chars)
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE t1
  SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=?)
MATERIALIZE t3
  SEARCH t2 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
SCAN t3
SEARCH t2 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=? AND _id=?)
BLOOM FILTER ON t1 (bookTitle=?)
SEARCH t1 USING AUTOMATIC COVERING INDEX (bookTitle=?)
```

</details>

<details><summary><code>lookup:title:keys:indexed</code>: declared index titleFr</summary>

```sql
SELECT ('{"review":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t1"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t1"."_instance", '')), 'null'), '') || COALESCE(',"rating":' || NULLIF(json_quote("t1"."rating"), 'null'), '') || COALESCE(',"bookTitle":' || NULLIF(json_quote("t1"."bookTitle"), 'null'), '') || COALESCE(',"bookHeading":' || NULLIF(json_quote("t1"."bookHeading"), 'null'), '') || (CASE WHEN COALESCE("t1"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t1"."_extra", '{}'), 2, length(COALESCE("t1"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || ',"book":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t2"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t2"."_instance", '')), 'null'), '') || COALESCE(',"category":' || NULLIF(json_quote("t2"."category"), 'null'), '') || COALESCE(',"title":' || "t2"."title", '') || (CASE WHEN COALESCE("t2"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t2"."_extra", '{}'), 2, length(COALESCE("t2"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || '}') AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT 20.0 OFFSET 0.0) AS "t1" CROSS JOIN "nested-bench__books_indexed" AS "t2" ON (("t2"."_instance" = 'bench') AND ((CAST(CASE WHEN json_type("t2"."title", '$. …(1592 chars)
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE t1
  SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=?)
SCAN t1
SEARCH t2 USING INDEX nested-bench__books_indexed__titleFr (_instance=? AND <expr>=?)
```

</details>

<details><summary><code>lookup:heading:path:bare</code>: declared index not used</summary>

```sql
SELECT json_set(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t0"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t0"."_instance", '')), 'null'), '') || COALESCE(',"rating":' || NULLIF(json_quote("t0"."rating"), 'null'), '') || COALESCE(',"bookTitle":' || NULLIF(json_quote("t0"."bookTitle"), 'null'), '') || COALESCE(',"bookHeading":' || NULLIF(json_quote("t0"."bookHeading"), 'null'), '') || (CASE WHEN COALESCE("t0"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t0"."_extra", '{}'), 2, length(COALESCE("t0"."_extra", '{}')) - 2) END)), 2) || '}'), '$."bookHeading"', json(COALESCE((SELECT ('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t1"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t1"."_instance", '')), 'null'), '') || COALESCE(',"category":' || NULLIF(json_quote("t1"."category"), 'null'), '') || COALESCE(',"title":' || "t1"."title", '') || (CASE WHEN COALESCE("t1"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t1"."_extra", '{}'), 2, length(COALESCE("t1"."_extra", '{}')) - 2) END)), 2) || '}') AS "value" FROM "nested-bench__books_bare" AS "t1" WHERE ("t1"."_instance" = 'bench') AND (CAST(CASE WHEN json_type("t1"."_extra", '$."_internal"."data"."title"."fr"') = 'text' THEN json_extract("t1"."_extra", '$."_internal"."data"."title"."fr"') END AS TEXT) = "t0"."bookHeading") LIMIT 1.0), 'null'))) AS "value" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" = 'be …(1527 chars)
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=?)
CORRELATED SCALAR SUBQUERY 1
  SEARCH t1 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
```

</details>

<details><summary><code>lookup:heading:path:indexed</code>: declared index not used</summary>

```sql
SELECT json_set(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t0"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t0"."_instance", '')), 'null'), '') || COALESCE(',"rating":' || NULLIF(json_quote("t0"."rating"), 'null'), '') || COALESCE(',"bookTitle":' || NULLIF(json_quote("t0"."bookTitle"), 'null'), '') || COALESCE(',"bookHeading":' || NULLIF(json_quote("t0"."bookHeading"), 'null'), '') || (CASE WHEN COALESCE("t0"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t0"."_extra", '{}'), 2, length(COALESCE("t0"."_extra", '{}')) - 2) END)), 2) || '}'), '$."bookHeading"', json(COALESCE((SELECT ('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t1"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t1"."_instance", '')), 'null'), '') || COALESCE(',"category":' || NULLIF(json_quote("t1"."category"), 'null'), '') || COALESCE(',"title":' || "t1"."title", '') || (CASE WHEN COALESCE("t1"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t1"."_extra", '{}'), 2, length(COALESCE("t1"."_extra", '{}')) - 2) END)), 2) || '}') AS "value" FROM "nested-bench__books_indexed" AS "t1" WHERE ("t1"."_instance" = 'bench') AND (CAST(CASE WHEN json_type("t1"."_extra", '$."_internal"."data"."title"."fr"') = 'text' THEN json_extract("t1"."_extra", '$."_internal"."data"."title"."fr"') END AS TEXT) = "t0"."bookHeading") LIMIT 1.0), 'null'))) AS "value" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" =  …(1530 chars)
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=?)
CORRELATED SCALAR SUBQUERY 1
  SEARCH t1 USING INDEX sqlite_autoindex_nested-bench__books_indexed_1 (_instance=?)
```

</details>

<details><summary><code>lookup:heading:keys:bare</code>: declared index not used</summary>

```sql
SELECT ('{"review":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t1"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t1"."_instance", '')), 'null'), '') || COALESCE(',"rating":' || NULLIF(json_quote("t1"."rating"), 'null'), '') || COALESCE(',"bookTitle":' || NULLIF(json_quote("t1"."bookTitle"), 'null'), '') || COALESCE(',"bookHeading":' || NULLIF(json_quote("t1"."bookHeading"), 'null'), '') || (CASE WHEN COALESCE("t1"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t1"."_extra", '{}'), 2, length(COALESCE("t1"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || ',"book":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t2"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t2"."_instance", '')), 'null'), '') || COALESCE(',"category":' || NULLIF(json_quote("t2"."category"), 'null'), '') || COALESCE(',"title":' || "t2"."title", '') || (CASE WHEN COALESCE("t2"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t2"."_extra", '{}'), 2, length(COALESCE("t2"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || '}') AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT 20.0 OFFSET 0.0) AS "t1" JOIN ((SELECT "t2"."_instance", "t2"."_id", CAST(CASE WHEN json_type("t2"."_extra", '$."_internal"."data"."title"."fr"') = 'text'  …(1833 chars)
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE t1
  SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=?)
MATERIALIZE t3
  SEARCH t2 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
SCAN t3
SEARCH t2 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=? AND _id=?)
BLOOM FILTER ON t1 (bookHeading=?)
SEARCH t1 USING AUTOMATIC COVERING INDEX (bookHeading=?)
```

</details>

<details><summary><code>lookup:heading:keys:indexed</code>: declared index not used</summary>

```sql
SELECT ('{"review":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t1"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t1"."_instance", '')), 'null'), '') || COALESCE(',"rating":' || NULLIF(json_quote("t1"."rating"), 'null'), '') || COALESCE(',"bookTitle":' || NULLIF(json_quote("t1"."bookTitle"), 'null'), '') || COALESCE(',"bookHeading":' || NULLIF(json_quote("t1"."bookHeading"), 'null'), '') || (CASE WHEN COALESCE("t1"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t1"."_extra", '{}'), 2, length(COALESCE("t1"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || ',"book":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t2"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t2"."_instance", '')), 'null'), '') || COALESCE(',"category":' || NULLIF(json_quote("t2"."category"), 'null'), '') || COALESCE(',"title":' || "t2"."title", '') || (CASE WHEN COALESCE("t2"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t2"."_extra", '{}'), 2, length(COALESCE("t2"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || '}') AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT 20.0 OFFSET 0.0) AS "t1" JOIN ((SELECT "t2"."_instance", "t2"."_id", CAST(CASE WHEN json_type("t2"."_extra", '$."_internal"."data"."title"."fr"') = 'text'  …(1839 chars)
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE t1
  SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=?)
MATERIALIZE t3
  SEARCH t2 USING INDEX sqlite_autoindex_nested-bench__books_indexed_1 (_instance=?)
SCAN t3
SEARCH t2 USING INDEX sqlite_autoindex_nested-bench__books_indexed_1 (_instance=? AND _id=?)
BLOOM FILTER ON t1 (bookHeading=?)
SEARCH t1 USING AUTOMATIC COVERING INDEX (bookHeading=?)
```

</details>
