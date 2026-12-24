# SQLite: Lookup from a page of 20 rows

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>lookup:heading:decorators:bare</code>: declared index not used</summary>

```sql
SELECT ('{"review":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t1"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t1"."_instance", '')), 'null'), '') || COALESCE(',"rating":' || NULLIF(json_quote("t1"."rating"), 'null'), '') || COALESCE(',"bookTitle":' || NULLIF(json_quote("t1"."bookTitle"), 'null'), '') || COALESCE(',"bookHeading":' || NULLIF(json_quote("t1"."bookHeading"), 'null'), '') || (CASE WHEN COALESCE("t1"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t1"."_extra", '{}'), 2, length(COALESCE("t1"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || ',"book":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t2"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t2"."_instance", '')), 'null'), '') || COALESCE(',"category":' || NULLIF(json_quote("t2"."category"), 'null'), '') || COALESCE(',"title":' || "t2"."title", '') || (CASE WHEN COALESCE("t2"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t2"."_extra", '{}'), 2, length(COALESCE("t2"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || '}') AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT 20.0 OFFSET 0.0) AS "t1" JOIN ((SELECT "t2"."_instance", "t2"."_id", CAST(CASE WHEN json_type(COALESCE(NULLIF(("t2"."_extra" -> '$."_internal"."data"."titl …(2010 chars)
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

<details><summary><code>lookup:heading:decorators:indexed</code>: declared index not used</summary>

```sql
SELECT ('{"review":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t1"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t1"."_instance", '')), 'null'), '') || COALESCE(',"rating":' || NULLIF(json_quote("t1"."rating"), 'null'), '') || COALESCE(',"bookTitle":' || NULLIF(json_quote("t1"."bookTitle"), 'null'), '') || COALESCE(',"bookHeading":' || NULLIF(json_quote("t1"."bookHeading"), 'null'), '') || (CASE WHEN COALESCE("t1"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t1"."_extra", '{}'), 2, length(COALESCE("t1"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || ',"book":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t2"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t2"."_instance", '')), 'null'), '') || COALESCE(',"category":' || NULLIF(json_quote("t2"."category"), 'null'), '') || COALESCE(',"title":' || "t2"."title", '') || (CASE WHEN COALESCE("t2"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t2"."_extra", '{}'), 2, length(COALESCE("t2"."_extra", '{}')) - 2) END)), 2) || '}'), 'null') || '}') AS "value" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT 20.0 OFFSET 0.0) AS "t1" JOIN ((SELECT "t2"."_instance", "t2"."_id", CAST(CASE WHEN json_type(COALESCE(NULLIF(("t2"."_extra" -> '$."_internal"."data"."titl …(2016 chars)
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

<details><summary><code>lookup:ids:list:bare</code>: declared index not used</summary>

```sql
SELECT json_set(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t0"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t0"."_instance", '')), 'null'), '') || COALESCE(',"books":' || "t0"."books", '') || (CASE WHEN COALESCE("t0"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t0"."_extra", '{}'), 2, length(COALESCE("t0"."_extra", '{}')) - 2) END)), 2) || '}'), '$."books"', json(COALESCE(((SELECT COALESCE('[' || group_concat(COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote("t1"."_id"), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF("t1"."_instance", '')), 'null'), '') || COALESCE(',"category":' || NULLIF(json_quote("t1"."category"), 'null'), '') || COALESCE(',"title":' || "t1"."title", '') || (CASE WHEN COALESCE("t1"."_extra", '{}') = '{}' THEN '' ELSE ',' || substr(COALESCE("t1"."_extra", '{}'), 2, length(COALESCE("t1"."_extra", '{}')) - 2) END)), 2) || '}'), 'null'), ',') || ']', '[]') AS "value" FROM "nested-bench__books_bare" AS "t1" WHERE ("t1"."_instance" = 'bench') AND ("t1"."_id" IN (SELECT CAST(CASE WHEN NULLIF("t2"."type", 'null') = 'text' THEN "t2"."value" END AS TEXT) FROM json_each((CASE WHEN json_type("t0"."books") = 'array' THEN "t0"."books" WHEN json_type("t0"."books") = 'object' THEN '[]' ELSE ('[' || COALESCE("t0"."books", 'null') || ']') END)) AS "t2")) AND (((CASE json_type("t0"."books") WHEN 'null' THEN -9e999 WHEN 'false' THEN x'00' WHEN 'true' THEN x'01' WHEN 'array' THE …(2078 chars)
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__shelves_1 (_instance=?)
CORRELATED SCALAR SUBQUERY 3
  SEARCH t1 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=? AND _id=?)
  CORRELATED LIST SUBQUERY 1
    SCAN t2 VIRTUAL TABLE INDEX 1:
  CORRELATED SCALAR SUBQUERY 2
    SCAN held VIRTUAL TABLE INDEX 1:
```

</details>
