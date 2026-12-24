# SQLite: Count of the books of each category

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>group:category:field:bare</code>: declared index not used</summary>

```sql
SELECT ('{"category":' || COALESCE(NULLIF(json_quote("t0"."category"), 'null'), 'null') || ',"books":' || COALESCE(NULLIF(json_quote((SELECT CAST(COUNT((CASE WHEN ("t0"."category" IS NULL OR 1) THEN 1 END)) AS REAL))), 'null'), 'null') || '}') AS "value" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') GROUP BY "t0"."category"
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
USE TEMP B-TREE FOR GROUP BY
CORRELATED SCALAR SUBQUERY 1
  SCAN CONSTANT ROW
```

</details>

<details><summary><code>group:category:mapped:bare</code>: declared index not used</summary>

```sql
SELECT ('{"category":' || COALESCE(NULLIF(json_quote("t1"."c0"), 'null'), 'null') || ',"books":' || COALESCE(NULLIF(json_quote((SELECT CAST(COUNT((CASE WHEN ("t1"."c0" IS NULL OR 1) THEN 1 END)) AS REAL))), 'null'), 'null') || '}') AS "value" FROM (SELECT "t0"."category" AS "c0", CAST(CASE WHEN json_type("t0"."title", '$."fr"') = 'text' THEN json_extract("t0"."title", '$."fr"') END AS TEXT) AS "c1" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT -1) AS "t1" GROUP BY "t1"."c0"
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE t1
  SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
SCAN t1
USE TEMP B-TREE FOR GROUP BY
CORRELATED SCALAR SUBQUERY 1
  SCAN CONSTANT ROW
```

</details>

<details><summary><code>group:half:filtered:bare</code>: declared index not used</summary>

```sql
SELECT ('{"category":' || COALESCE(NULLIF(json_quote("t0"."category"), 'null'), 'null') || ',"books":' || COALESCE(NULLIF(json_quote((SELECT CAST(COUNT((CASE WHEN ("t0"."category" IS NULL OR 1) THEN 1 END)) FILTER (WHERE (("t0"."_id" < 'book-050000'))) AS REAL))), 'null'), 'null') || '}') AS "value" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') GROUP BY "t0"."category"
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
USE TEMP B-TREE FOR GROUP BY
CORRELATED SCALAR SUBQUERY 1
  SCAN CONSTANT ROW
```

</details>
