# SQLite: Filter on equality

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>filter:title:keys:bare</code>: declared index not used</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') AND ((CAST(CASE WHEN json_type("t0"."title", '$."fr"') = 'text' THEN json_extract("t0"."title", '$."fr"') END AS TEXT) = 'titre 067999'))
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
```

</details>

<details><summary><code>filter:title:keys:indexed</code>: declared index titleFr</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_indexed" AS "t0" WHERE ("t0"."_instance" = 'bench') AND ((CAST(CASE WHEN json_type("t0"."title", '$."fr"') = 'text' THEN json_extract("t0"."title", '$."fr"') END AS TEXT) = 'titre 067999'))
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX nested-bench__books_indexed__titleFr (_instance=? AND <expr>=?)
```

</details>

<details><summary><code>filter:heading:keys:bare</code>: declared index not used</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') AND ((CAST(CASE WHEN json_type("t0"."_extra", '$."_internal"."data"."title"."fr"') = 'text' THEN json_extract("t0"."_extra", '$."_internal"."data"."title"."fr"') END AS TEXT) = 'intitulé 016147'))
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
```

</details>

<details><summary><code>filter:heading:keys:indexed</code>: declared index not used</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_indexed" AS "t0" WHERE ("t0"."_instance" = 'bench') AND ((CAST(CASE WHEN json_type("t0"."_extra", '$."_internal"."data"."title"."fr"') = 'text' THEN json_extract("t0"."_extra", '$."_internal"."data"."title"."fr"') END AS TEXT) = 'intitulé 016147'))
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_indexed_1 (_instance=?)
```

</details>

<details><summary><code>filter:heading:decorators:bare</code>: declared index not used</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_bare" AS "t0" WHERE ("t0"."_instance" = 'bench') AND ((CAST(CASE WHEN json_type(COALESCE(NULLIF(("t0"."_extra" -> '$."_internal"."data"."title"."fr"'), 'null'), ("t0"."_extra" -> '$."_internal"."data"."title"."en"'))) = 'text' THEN json_extract(COALESCE(NULLIF(("t0"."_extra" -> '$."_internal"."data"."title"."fr"'), 'null'), ("t0"."_extra" -> '$."_internal"."data"."title"."en"')), '$') END AS TEXT) = 'intitulé 016147'))
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_bare_1 (_instance=?)
```

</details>

<details><summary><code>filter:heading:decorators:indexed</code>: declared index not used</summary>

```sql
SELECT "t0"."_id", "t0"."_instance", "t0"."category", "t0"."title", "t0"."_extra" FROM "nested-bench__books_indexed" AS "t0" WHERE ("t0"."_instance" = 'bench') AND ((CAST(CASE WHEN json_type(COALESCE(NULLIF(("t0"."_extra" -> '$."_internal"."data"."title"."fr"'), 'null'), ("t0"."_extra" -> '$."_internal"."data"."title"."en"'))) = 'text' THEN json_extract(COALESCE(NULLIF(("t0"."_extra" -> '$."_internal"."data"."title"."fr"'), 'null'), ("t0"."_extra" -> '$."_internal"."data"."title"."en"')), '$') END AS TEXT) = 'intitulé 016147'))
```

```text
EXPLAIN QUERY PLAN
SEARCH t0 USING INDEX sqlite_autoindex_nested-bench__books_indexed_1 (_instance=?)
```

</details>
