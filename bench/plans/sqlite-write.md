# SQLite: Writes

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>write:one:update:bare</code>: declared index not used</summary>

```sql
UPDATE "nested-bench__reviews" AS "w0" SET "rating" = 1.0 WHERE ("w0"."_instance", "w0"."_id") IN (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" = 'bench') AND ("t0"."_id" = 'review-054321')) AS "t1") AND (NOT ("w0"."rating" IS 1.0))
```

```text
EXPLAIN QUERY PLAN
SEARCH w0 USING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=? AND _id=?)
LIST SUBQUERY 3
  SEARCH t0 USING COVERING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=? AND _id=?)
```

</details>

<details><summary><code>write:hundred:insert:bare</code>: declared index not used</summary>

```sql
INSERT INTO "nested-bench__reviews" ("_id", "_instance", "rating", "bookTitle", "bookHeading", "_extra") VALUES ('review-extra-0', 'bench', 1.0, 'titre 000000', 'intitulé 000000', '{}'), ('review-extra-1', 'bench', 2.0, 'titre 087081', 'intitulé 079651', '{}'), ('review-extra-2', 'bench', 3.0, 'titre 074162', 'intitulé 059302', '{}'), ('review-extra-3', 'bench', 4.0, 'titre 061243', 'intitulé 038953', '{}'), ('review-extra-4', 'bench', 5.0, 'titre 048324', 'intitulé 018604', '{}'), ('review-extra-5', 'bench', 1.0, 'titre 035405', 'intitulé 098255', '{}'), ('review-extra-6', 'bench', 2.0, 'titre 022486', 'intitulé 077906', '{}'), ('review-extra-7', 'bench', 3.0, 'titre 009567', 'intitulé 057557', '{}'), ('review-extra-8', 'bench', 4.0, 'titre 096648', 'intitulé 037208', '{}'), ('review-extra-9', 'bench', 5.0, 'titre 083729', 'intitulé 016859', '{}'), ('review-extra-10', 'bench', 1.0, 'titre 070810', 'intitulé 096510', '{}'), ('review-extra-11', 'bench', 2.0, 'titre 057891', 'intitulé 076161', '{}'), ('review-extra-12', 'bench', 3.0, 'titre 044972', 'intitulé 055812', '{}'), ('review-extra-13', 'bench', 4.0, 'titre 032053', 'intitulé 035463', '{}'), ('review-extra-14', 'bench', 5.0, 'titre 019134', 'intitulé 015114', '{}'), ('review-extra-15', 'bench', 1.0, 'titre 006215', 'intitulé 094765', '{}'), ('review-extra-16', 'bench', 2.0, 'titre 093296', 'intitulé 074416', '{}'), ('review-extra-17', 'bench', 3.0, 'titre 080377', 'intitulé 054067', '{}'), ('review-extra-18', 'bench', 4 …(7700 chars)
```

```text
EXPLAIN QUERY PLAN
SCAN 100-ROW VALUES CLAUSE
```

```sql
DELETE FROM "nested-bench__reviews" AS "w0" WHERE ("w0"."_instance", "w0"."_id") IN (SELECT "t1"."_instance", "t1"."_id" FROM (SELECT "t0"."_id", "t0"."_instance", "t0"."rating", "t0"."bookTitle", "t0"."bookHeading", "t0"."_extra" FROM "nested-bench__reviews" AS "t0" WHERE ("t0"."_instance" = 'bench') AND ("t0"."_id" IN ('review-extra-0', 'review-extra-1', 'review-extra-2', 'review-extra-3', 'review-extra-4', 'review-extra-5', 'review-extra-6', 'review-extra-7', 'review-extra-8', 'review-extra-9', 'review-extra-10', 'review-extra-11', 'review-extra-12', 'review-extra-13', 'review-extra-14', 'review-extra-15', 'review-extra-16', 'review-extra-17', 'review-extra-18', 'review-extra-19', 'review-extra-20', 'review-extra-21', 'review-extra-22', 'review-extra-23', 'review-extra-24', 'review-extra-25', 'review-extra-26', 'review-extra-27', 'review-extra-28', 'review-extra-29', 'review-extra-30', 'review-extra-31', 'review-extra-32', 'review-extra-33', 'review-extra-34', 'review-extra-35', 'review-extra-36', 'review-extra-37', 'review-extra-38', 'review-extra-39', 'review-extra-40', 'review-extra-41', 'review-extra-42', 'review-extra-43', 'review-extra-44', 'review-extra-45', 'review-extra-46', 'review-extra-47', 'review-extra-48', 'review-extra-49', 'review-extra-50', 'review-extra-51', 'review-extra-52', 'review-extra-53', 'review-extra-54', 'review-extra-55', 'review-extra-56', 'review-extra-57', 'review-extra-58', 'review-extra-59', 'review-extra-60', 'review-extra-61', 'review-e …(2223 chars)
```

```text
EXPLAIN QUERY PLAN
SEARCH w0 USING COVERING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=? AND _id=?)
LIST SUBQUERY 3
  SEARCH t0 USING COVERING INDEX sqlite_autoindex_nested-bench__reviews_1 (_instance=? AND _id=?)
```

</details>
