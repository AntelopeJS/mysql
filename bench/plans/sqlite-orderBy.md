# SQLite: orderBy, then slice(0, 20)

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>orderBy:title:path:bare</code>: declared index not used</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') ORDER BY CAST(CASE WHEN json_type("t0"."title", '$."fr"') = 'text' THEN json_extract("t0"."title", '$."fr"') END AS TEXT) ASC LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
USE TEMP B-TREE FOR ORDER BY
```

</details>

<details><summary><code>orderBy:title:path:indexed</code>: declared index titleFr</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_indexed" AS "t0" WHERE ("t0"."_instance" = 'bench') ORDER BY CAST(CASE WHEN json_type("t0"."title", '$."fr"') = 'text' THEN json_extract("t0"."title", '$."fr"') END AS TEXT) ASC LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX nested-bench__books_indexed__titleFr (_instance=?)
```

</details>

<details><summary><code>orderBy:title:keys:bare</code>: declared index not used</summary>

```sql
SELECT "t1"."value" AS "value" FROM (SELECT ('{"_id":' || COALESCE(NULLIF(json_quote("t0"."_id"), 'null'), 'null') || ',"sortKey":' || COALESCE(NULLIF(json_quote(CAST(CASE WHEN json_type("t0"."title", '$."fr"') = 'text' THEN json_extract("t0"."title", '$."fr"') END AS TEXT)), 'null'), 'null') || '}') AS "value" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT -1) AS "t1" ORDER BY CAST(CASE WHEN json_type("t1"."value", '$."sortKey"') = 'text' THEN json_extract("t1"."value", '$."sortKey"') END AS TEXT) ASC LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE t1
  SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
SCAN t1
USE TEMP B-TREE FOR ORDER BY
```

</details>

<details><summary><code>orderBy:title:keys:indexed</code>: declared index not used</summary>

```sql
SELECT "t1"."value" AS "value" FROM (SELECT ('{"_id":' || COALESCE(NULLIF(json_quote("t0"."_id"), 'null'), 'null') || ',"sortKey":' || COALESCE(NULLIF(json_quote(CAST(CASE WHEN json_type("t0"."title", '$."fr"') = 'text' THEN json_extract("t0"."title", '$."fr"') END AS TEXT)), 'null'), 'null') || '}') AS "value" FROM "nested-bench__books_indexed" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT -1) AS "t1" ORDER BY CAST(CASE WHEN json_type("t1"."value", '$."sortKey"') = 'text' THEN json_extract("t1"."value", '$."sortKey"') END AS TEXT) ASC LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE t1
  SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_indexed_1 (_instance=?)
SCAN t1
USE TEMP B-TREE FOR ORDER BY
```

</details>

<details><summary><code>orderBy:heading:path:bare</code>: declared index not used</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') ORDER BY (CASE json_type("t0"."_extra", '$."_internal"."data"."title"."fr"') WHEN 'null' THEN -9e999 WHEN 'false' THEN x'00' WHEN 'true' THEN x'01' WHEN 'array' THEN x'02' WHEN 'object' THEN x'03' ELSE json_extract("t0"."_extra", '$."_internal"."data"."title"."fr"') END) ASC LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
USE TEMP B-TREE FOR ORDER BY
```

</details>

<details><summary><code>orderBy:heading:path:indexed</code>: declared index internalTitleFr</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_indexed" AS "t0" WHERE ("t0"."_instance" = 'bench') ORDER BY (CASE json_type("t0"."_extra", '$."_internal"."data"."title"."fr"') WHEN 'null' THEN -9e999 WHEN 'false' THEN x'00' WHEN 'true' THEN x'01' WHEN 'array' THEN x'02' WHEN 'object' THEN x'03' ELSE json_extract("t0"."_extra", '$."_internal"."data"."title"."fr"') END) ASC LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX nested-bench__books_indexed__internalTitleFr (_instance=?)
```

</details>

<details><summary><code>orderBy:heading:keys:bare</code>: declared index not used</summary>

```sql
SELECT "t1"."value" AS "value" FROM (SELECT ('{"_id":' || COALESCE(NULLIF(json_quote("t0"."_id"), 'null'), 'null') || ',"sortKey":' || COALESCE(("t0"."_extra" -> '$."_internal"."data"."title"."fr"'), 'null') || '}') AS "value" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT -1) AS "t1" ORDER BY (CASE json_type("t1"."value", '$."sortKey"') WHEN 'null' THEN -9e999 WHEN 'false' THEN x'00' WHEN 'true' THEN x'01' WHEN 'array' THEN x'02' WHEN 'object' THEN x'03' ELSE json_extract("t1"."value", '$."sortKey"') END) ASC LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE t1
  SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
SCAN t1
USE TEMP B-TREE FOR ORDER BY
```

</details>

<details><summary><code>orderBy:heading:keys:indexed</code>: declared index not used</summary>

```sql
SELECT "t1"."value" AS "value" FROM (SELECT ('{"_id":' || COALESCE(NULLIF(json_quote("t0"."_id"), 'null'), 'null') || ',"sortKey":' || COALESCE(("t0"."_extra" -> '$."_internal"."data"."title"."fr"'), 'null') || '}') AS "value" FROM "nested-bench__books_indexed" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT -1) AS "t1" ORDER BY (CASE json_type("t1"."value", '$."sortKey"') WHEN 'null' THEN -9e999 WHEN 'false' THEN x'00' WHEN 'true' THEN x'01' WHEN 'array' THEN x'02' WHEN 'object' THEN x'03' ELSE json_extract("t1"."value", '$."sortKey"') END) ASC LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE t1
  SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_indexed_1 (_instance=?)
SCAN t1
USE TEMP B-TREE FOR ORDER BY
```

</details>

<details><summary><code>orderBy:heading:decorators:bare</code>: declared index not used</summary>

```sql
SELECT "t1"."value" AS "value" FROM (SELECT ('{"_id":' || COALESCE(NULLIF(json_quote("t0"."_id"), 'null'), 'null') || ',"sortKey":' || COALESCE(COALESCE(NULLIF(("t0"."_extra" -> '$."_internal"."data"."title"."fr"'), 'null'), ("t0"."_extra" -> '$."_internal"."data"."title"."en"')), 'null') || '}') AS "value" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT -1) AS "t1" ORDER BY (CASE json_type("t1"."value", '$."sortKey"') WHEN 'null' THEN -9e999 WHEN 'false' THEN x'00' WHEN 'true' THEN x'01' WHEN 'array' THEN x'02' WHEN 'object' THEN x'03' ELSE json_extract("t1"."value", '$."sortKey"') END) ASC LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE t1
  SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
SCAN t1
USE TEMP B-TREE FOR ORDER BY
```

</details>

<details><summary><code>orderBy:heading:decorators:indexed</code>: declared index not used</summary>

```sql
SELECT "t1"."value" AS "value" FROM (SELECT ('{"_id":' || COALESCE(NULLIF(json_quote("t0"."_id"), 'null'), 'null') || ',"sortKey":' || COALESCE(COALESCE(NULLIF(("t0"."_extra" -> '$."_internal"."data"."title"."fr"'), 'null'), ("t0"."_extra" -> '$."_internal"."data"."title"."en"')), 'null') || '}') AS "value" FROM "nested-bench__books_indexed" AS "t0" WHERE ("t0"."_instance" = 'bench') LIMIT -1) AS "t1" ORDER BY (CASE json_type("t1"."value", '$."sortKey"') WHEN 'null' THEN -9e999 WHEN 'false' THEN x'00' WHEN 'true' THEN x'01' WHEN 'array' THEN x'02' WHEN 'object' THEN x'03' ELSE json_extract("t1"."value", '$."sortKey"') END) ASC LIMIT 20.0 OFFSET 0.0
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE t1
  SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_indexed_1 (_instance=?)
SCAN t1
USE TEMP B-TREE FOR ORDER BY
```

</details>
