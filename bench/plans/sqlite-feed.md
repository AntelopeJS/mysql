# SQLite: From a write to its event

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>feed:own:changes:bare</code>: declared index not used</summary>

```sql
UPDATE "nested-bench__notes" AS "w0" SET "label" = 'write 1798016847658 4' WHERE ("w0"."_instance", "w0"."_id") IN (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."label", "t0"."_extra" FROM "nested-bench__notes" AS "t0" WHERE ("t0"."_instance" = 'small') AND ("t0"."_id" = 'note-000000')) AS "t1") AND (NOT ("w0"."label" IS 'write 1798016847658 4'))
```

```text
EXPLAIN QUERY PLAN
SEARCH w0 USING INDEX sqlite_autoindex_nested-bench__notes_1 (_instance=? AND _id=?)
LIST SUBQUERY 3
  SEARCH t0 USING COVERING INDEX sqlite_autoindex_nested-bench__notes_1 (_instance=? AND _id=?)
```

```sql
SELECT c.epoch AS epoch, c.frontier AS frontier, c.high_water AS high_water, e.seq AS seq, e.op AS op, e.old_side AS old_side, e.new_side AS new_side FROM (SELECT COALESCE((SELECT b."inst" FROM "__antelope_changes" AS b WHERE b."seq" = 0), '') AS epoch, COALESCE((SELECT s.seq FROM sqlite_sequence AS s WHERE s.name = '__antelope_changes'), 0) AS frontier, (SELECT r."high_water" FROM "__antelope_change_reaped" AS r WHERE r."tbl" = 'nested-bench__notes') AS high_water) AS c LEFT JOIN (SELECT "ev"."seq" AS seq, "ev"."op" AS op, CASE WHEN "ev"."old_row" IS NOT NULL THEN (SELECT ('{"doc":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote(CAST(CASE WHEN json_type("s"."value", '$."_id"') = 'text' THEN json_extract("s"."value", '$."_id"') END AS TEXT)), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF(CAST(CASE WHEN json_type("s"."value", '$."_instance"') = 'text' THEN json_extract("s"."value", '$."_instance"') END AS TEXT), '')), 'null'), '') || COALESCE(',"label":' || NULLIF(json_quote((CASE WHEN (json_type("s"."value", '$."label"') IS NOT NULL) THEN CAST(CASE WHEN json_type("s"."value", '$."label"') = 'text' THEN json_extract("s"."value", '$."label"') END AS TEXT) ELSE CAST(CASE WHEN json_type((("s"."value" -> '$."_extra"') -> '$[0]'), '$."label"') = 'text' THEN json_extract((("s"."value" -> '$."_extra"') -> '$[0]'), '$."label"') END AS TEXT) END)), 'null'), '') || (CASE WHEN COALESCE((("s"."value" -> '$."_extra"') -> '$[0]'), '{}') = '{}' THE …(3374 chars)
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE c
  SCAN CONSTANT ROW
  SCALAR SUBQUERY 1
    SEARCH b USING INTEGER PRIMARY KEY (rowid=?)
  SCALAR SUBQUERY 2
    SCAN s
  SCALAR SUBQUERY 3
    SEARCH r USING PRIMARY KEY (tbl=?)
MATERIALIZE e
  SEARCH ev USING INDEX __antelope_changes_tbl (tbl=? AND seq>?)
  CORRELATED SCALAR SUBQUERY 6
    CO-ROUTINE s
      SCAN CONSTANT ROW
    SCAN s
  CORRELATED SCALAR SUBQUERY 8
    CO-ROUTINE s
      SCAN CONSTANT ROW
    SCAN s
SCAN c
SCAN e LEFT-JOIN
USE TEMP B-TREE FOR ORDER BY
```

</details>

<details><summary><code>feed:quiet:changes:bare</code>: declared index not used</summary>

```sql
UPDATE "nested-bench__notes" AS "w0" SET "label" = 'write 1798016860296 5' WHERE ("w0"."_instance", "w0"."_id") IN (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."label", "t0"."_extra" FROM "nested-bench__notes" AS "t0" WHERE ("t0"."_instance" = 'small') AND ("t0"."_id" = 'note-000000')) AS "t1") AND (NOT ("w0"."label" IS 'write 1798016860296 5'))
```

```text
EXPLAIN QUERY PLAN
SEARCH w0 USING INDEX sqlite_autoindex_nested-bench__notes_1 (_instance=? AND _id=?)
LIST SUBQUERY 3
  SEARCH t0 USING COVERING INDEX sqlite_autoindex_nested-bench__notes_1 (_instance=? AND _id=?)
```

```sql
SELECT c.epoch AS epoch, c.frontier AS frontier, c.high_water AS high_water, e.seq AS seq, e.op AS op, e.old_side AS old_side, e.new_side AS new_side FROM (SELECT COALESCE((SELECT b."inst" FROM "__antelope_changes" AS b WHERE b."seq" = 0), '') AS epoch, COALESCE((SELECT s.seq FROM sqlite_sequence AS s WHERE s.name = '__antelope_changes'), 0) AS frontier, (SELECT r."high_water" FROM "__antelope_change_reaped" AS r WHERE r."tbl" = 'nested-bench__notes') AS high_water) AS c LEFT JOIN (SELECT "ev"."seq" AS seq, "ev"."op" AS op, CASE WHEN "ev"."old_row" IS NOT NULL THEN (SELECT ('{"doc":' || COALESCE(('{' || substr((COALESCE(',"_id":' || NULLIF(json_quote(CAST(CASE WHEN json_type("s"."value", '$."_id"') = 'text' THEN json_extract("s"."value", '$."_id"') END AS TEXT)), 'null'), '') || COALESCE(',"_instance":' || NULLIF(json_quote(NULLIF(CAST(CASE WHEN json_type("s"."value", '$."_instance"') = 'text' THEN json_extract("s"."value", '$."_instance"') END AS TEXT), '')), 'null'), '') || COALESCE(',"label":' || NULLIF(json_quote((CASE WHEN (json_type("s"."value", '$."label"') IS NOT NULL) THEN CAST(CASE WHEN json_type("s"."value", '$."label"') = 'text' THEN json_extract("s"."value", '$."label"') END AS TEXT) ELSE CAST(CASE WHEN json_type((("s"."value" -> '$."_extra"') -> '$[0]'), '$."label"') = 'text' THEN json_extract((("s"."value" -> '$."_extra"') -> '$[0]'), '$."label"') END AS TEXT) END)), 'null'), '') || (CASE WHEN COALESCE((("s"."value" -> '$."_extra"') -> '$[0]'), '{}') = '{}' THE …(3375 chars)
```

```text
EXPLAIN QUERY PLAN
CO-ROUTINE c
  SCAN CONSTANT ROW
  SCALAR SUBQUERY 1
    SEARCH b USING INTEGER PRIMARY KEY (rowid=?)
  SCALAR SUBQUERY 2
    SCAN s
  SCALAR SUBQUERY 3
    SEARCH r USING PRIMARY KEY (tbl=?)
MATERIALIZE e
  SEARCH ev USING INDEX __antelope_changes_tbl (tbl=? AND seq>?)
  CORRELATED SCALAR SUBQUERY 6
    CO-ROUTINE s
      SCAN CONSTANT ROW
    SCAN s
  CORRELATED SCALAR SUBQUERY 8
    CO-ROUTINE s
      SCAN CONSTANT ROW
    SCAN s
SCAN c
SCAN e LEFT-JOIN
USE TEMP B-TREE FOR ORDER BY
```

</details>
