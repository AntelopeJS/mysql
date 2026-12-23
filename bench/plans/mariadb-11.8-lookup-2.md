# MariaDB 11.8: Lookup from a page of 20 rows

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>lookup:heading:keys:bare</code>: declared index not used</summary>

```sql
SELECT JSON_OBJECT('review', JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`_id`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), '_instance', JSON_EXTRACT(CONVERT(JSON_QUOTE(NULLIF(`t1`.`_instance`, '')) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'rating', JSON_EXTRACT(CONVERT(IF(`t1`.`rating` = 0 AND ATAN2(`t1`.`rating`, -1) < 0, '-0', `t1`.`rating`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'bookTitle', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`bookTitle`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'bookHeading', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`bookHeading`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'))), JSON_REMOVE(COALESCE(`t1`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."rating"', '$."bookTitle"', '$."bookHeading"')), 'book', JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t2`.`_id`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), '_instance', JSON_EXTRACT(CONVERT(JSON_QUOTE(NULLIF(`t2`.`_instance`, '')) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'category', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t2`.`category`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'))), IF(`t2`.`title` IS NULL, JSON_OBJECT(), JSON_OBJECT('title', `t2`.`title`)), JSON_REMOVE(COALESCE(`t2`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."category"', '$."title"'))) AS `value` FROM (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`r …(2197 chars)
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | ALL | NULL | NULL | NULL | 20 | 100 |
1 | PRIMARY | <derived3> | ALL | NULL | NULL | NULL | 96434 | 100 | Using where; Using join buffer (flat, BNL join)
1 | PRIMARY | t2 | eq_ref | PRIMARY | PRIMARY | 2564 | 1 | 100 |
3 | DERIVED | t2 | ALL | PRIMARY | NULL | NULL | 96434 | 100 | Using where
2 | DERIVED | t0 | ref | PRIMARY | PRIMARY | 514 | 99640 | 100 | Using where

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | PRIMARY | <derived2> | ALL | NULL | NULL | NULL | NULL | 20 | 20.00 | 100 | 100 |
1 | PRIMARY | <derived3> | ALL | NULL | NULL | NULL | NULL | 96434 | 100000.00 | 100 | 0 | Using where; Using join buffer (flat, BNL join)
1 | PRIMARY | t2 | eq_ref | PRIMARY | PRIMARY | 2564 | t3._instance,t3._id | 1 | 1.00 | 100 | 100 |
3 | DERIVED | t2 | ALL | PRIMARY | NULL | NULL | NULL | 96434 | 100100.00 | 100 | 99.9 | Using where
2 | DERIVED | t0 | ref | PRIMARY | PRIMARY | 514 | const | 99640 | 20.00 | 100 | 100 | Using where
```

</details>

<details><summary><code>lookup:heading:keys:indexed</code>: declared index internalTitleFr</summary>

```sql
SELECT JSON_OBJECT('review', JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`_id`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), '_instance', JSON_EXTRACT(CONVERT(JSON_QUOTE(NULLIF(`t1`.`_instance`, '')) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'rating', JSON_EXTRACT(CONVERT(IF(`t1`.`rating` = 0 AND ATAN2(`t1`.`rating`, -1) < 0, '-0', `t1`.`rating`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'bookTitle', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`bookTitle`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'bookHeading', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`bookHeading`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'))), JSON_REMOVE(COALESCE(`t1`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."rating"', '$."bookTitle"', '$."bookHeading"')), 'book', JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t2`.`_id`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), '_instance', JSON_EXTRACT(CONVERT(JSON_QUOTE(NULLIF(`t2`.`_instance`, '')) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'category', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t2`.`category`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'))), IF(`t2`.`title` IS NULL, JSON_OBJECT(), JSON_OBJECT('title', `t2`.`title`)), JSON_REMOVE(COALESCE(`t2`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."category"', '$."title"'))) AS `value` FROM (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`r …(2083 chars)
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | ALL | NULL | NULL | NULL | 20 | 100 |
1 | PRIMARY | t2 | ref | PRIMARY,titleFr,internalTitleFr | internalTitleFr | 3069 | 1 | 100 | Using where
2 | DERIVED | t0 | ref | PRIMARY | PRIMARY | 514 | 99640 | 100 | Using where

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | PRIMARY | <derived2> | ALL | NULL | NULL | NULL | NULL | 20 | 20.00 | 100 | 100 |
1 | PRIMARY | t2 | ref | PRIMARY,titleFr,internalTitleFr | internalTitleFr | 3069 | const,func | 1 | 1.00 | 100 | 100 | Using where
2 | DERIVED | t0 | ref | PRIMARY | PRIMARY | 514 | const | 99640 | 20.00 | 100 | 100 | Using where
```

</details>

<details><summary><code>lookup:heading:decorators:bare</code>: declared index not used</summary>

```sql
SELECT JSON_OBJECT('review', JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`_id`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), '_instance', JSON_EXTRACT(CONVERT(JSON_QUOTE(NULLIF(`t1`.`_instance`, '')) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'rating', JSON_EXTRACT(CONVERT(IF(`t1`.`rating` = 0 AND ATAN2(`t1`.`rating`, -1) < 0, '-0', `t1`.`rating`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'bookTitle', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`bookTitle`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'bookHeading', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`bookHeading`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'))), JSON_REMOVE(COALESCE(`t1`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."rating"', '$."bookTitle"', '$."bookHeading"')), 'book', JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t2`.`_id`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), '_instance', JSON_EXTRACT(CONVERT(JSON_QUOTE(NULLIF(`t2`.`_instance`, '')) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'category', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t2`.`category`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'))), IF(`t2`.`title` IS NULL, JSON_OBJECT(), JSON_OBJECT('title', `t2`.`title`)), JSON_REMOVE(COALESCE(`t2`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."category"', '$."title"'))) AS `value` FROM (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`r …(2581 chars)
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | ALL | NULL | NULL | NULL | 20 | 100 |
1 | PRIMARY | <derived3> | ALL | NULL | NULL | NULL | 96434 | 100 | Using where; Using join buffer (flat, BNL join)
1 | PRIMARY | t2 | eq_ref | PRIMARY | PRIMARY | 2564 | 1 | 100 |
3 | DERIVED | t2 | ALL | PRIMARY | NULL | NULL | 96434 | 100 | Using where
2 | DERIVED | t0 | ref | PRIMARY | PRIMARY | 514 | 99640 | 100 | Using where

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | PRIMARY | <derived2> | ALL | NULL | NULL | NULL | NULL | 20 | 20.00 | 100 | 100 |
1 | PRIMARY | <derived3> | ALL | NULL | NULL | NULL | NULL | 96434 | 100000.00 | 100 | 0 | Using where; Using join buffer (flat, BNL join)
1 | PRIMARY | t2 | eq_ref | PRIMARY | PRIMARY | 2564 | t3._instance,t3._id | 1 | 1.00 | 100 | 100 |
3 | DERIVED | t2 | ALL | PRIMARY | NULL | NULL | NULL | 96434 | 100100.00 | 100 | 99.9 | Using where
2 | DERIVED | t0 | ref | PRIMARY | PRIMARY | 514 | const | 99640 | 20.00 | 100 | 100 | Using where
```

</details>

<details><summary><code>lookup:heading:decorators:indexed</code>: declared index internalTitleFr</summary>

```sql
SELECT JSON_OBJECT('review', JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`_id`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), '_instance', JSON_EXTRACT(CONVERT(JSON_QUOTE(NULLIF(`t1`.`_instance`, '')) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'rating', JSON_EXTRACT(CONVERT(IF(`t1`.`rating` = 0 AND ATAN2(`t1`.`rating`, -1) < 0, '-0', `t1`.`rating`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'bookTitle', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`bookTitle`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'bookHeading', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`bookHeading`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'))), JSON_REMOVE(COALESCE(`t1`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."rating"', '$."bookTitle"', '$."bookHeading"')), 'book', JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t2`.`_id`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), '_instance', JSON_EXTRACT(CONVERT(JSON_QUOTE(NULLIF(`t2`.`_instance`, '')) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'category', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t2`.`category`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'))), IF(`t2`.`title` IS NULL, JSON_OBJECT(), JSON_OBJECT('title', `t2`.`title`)), JSON_REMOVE(COALESCE(`t2`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."category"', '$."title"'))) AS `value` FROM (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`r …(2524 chars)
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | ALL | NULL | NULL | NULL | 20 | 100 |
1 | PRIMARY | t2 | ref_or_null | PRIMARY,titleFr,internalTitleFr | internalTitleFr | 3069 | 2 | 100 | Using where
2 | DERIVED | t0 | ref | PRIMARY | PRIMARY | 514 | 99640 | 100 | Using where

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | PRIMARY | <derived2> | ALL | NULL | NULL | NULL | NULL | 20 | 20.00 | 100 | 100 |
1 | PRIMARY | t2 | ref_or_null | PRIMARY,titleFr,internalTitleFr | internalTitleFr | 3069 | const,func | 2 | 1.00 | 100 | 100 | Using where
2 | DERIVED | t0 | ref | PRIMARY | PRIMARY | 514 | const | 99640 | 20.00 | 100 | 100 | Using where
```

</details>

<details><summary><code>lookup:ids:list:bare</code>: declared index not used</summary>

```sql
SELECT JSON_SET(JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t0`.`_id`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), '_instance', JSON_EXTRACT(CONVERT(JSON_QUOTE(NULLIF(`t0`.`_instance`, '')) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'))), IF(`t0`.`books` IS NULL, JSON_OBJECT(), JSON_OBJECT('books', `t0`.`books`)), JSON_REMOVE(COALESCE(`t0`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."books"')), '$."books"', ((SELECT COALESCE(JSON_ARRAYAGG(JSON_MERGE_PRESERVE(JSON_MERGE_PATCH(JSON_OBJECT(), JSON_OBJECT('_id', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`_id`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), '_instance', JSON_EXTRACT(CONVERT(JSON_QUOTE(NULLIF(`t1`.`_instance`, '')) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'), 'category', JSON_EXTRACT(CONVERT(JSON_QUOTE(`t1`.`category`) USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$'))), IF(`t1`.`title` IS NULL, JSON_OBJECT(), JSON_OBJECT('title', `t1`.`title`)), JSON_REMOVE(COALESCE(`t1`.`_extra`, JSON_OBJECT()), '$."_id"', '$."_instance"', '$."category"', '$."title"')) ORDER BY `t1`.`_id` ASC), JSON_ARRAY()) AS `value` FROM `nested-bench__books_bare` AS `t1` WHERE (`t1`.`_instance` = 'bench') AND (`t1`.`_id` IN (SELECT LEFT((CASE WHEN (JSON_TYPE(JSON_EXTRACT(CONVERT(`t2`.`value` USING utf8mb4) COLLATE `utf8mb4_nopad_bin`, '$')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(CONVERT(`t2`.`value` USING utf8mb4) COLLATE `utf8m …(80157 chars)
```

```text
EXPLAIN EXTENDED
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | t0 | ref | PRIMARY | PRIMARY | 514 | 99214 | 100 | Using where
2 | DEPENDENT SUBQUERY | t2 | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table; Start temporary
2 | DEPENDENT SUBQUERY | t1 | eq_ref | PRIMARY | PRIMARY | 2564 | 1 | 2.5 | Using where; End temporary
8 | DEPENDENT SUBQUERY | ajs_elements | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table
7 | DEPENDENT SUBQUERY | ajs_elements | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table
4 | DEPENDENT SUBQUERY | __member | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table; Using where
6 | DEPENDENT SUBQUERY | ajs_elements | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table
5 | DEPENDENT SUBQUERY | ajs_elements | ALL | NULL | NULL | NULL | 40 | 100 | Table function: json_table

ANALYZE
id | select_type | table | type | possible_keys | key | key_len | ref | rows | r_rows | filtered | r_filtered | Extra
1 | PRIMARY | t0 | ref | PRIMARY | PRIMARY | 514 | const | 99214 | 20.00 | 100 | 100 | Using where
2 | DEPENDENT SUBQUERY | t2 | ALL | NULL | NULL | NULL | NULL | 40 | 6.00 | 100 | 100 | Table function: json_table; Start temporary
2 | DEPENDENT SUBQUERY | t1 | eq_ref | PRIMARY | PRIMARY | 2564 | const,func | 1 | 1.00 | 2.5 | 100 | Using where; End temporary
8 | DEPENDENT SUBQUERY | ajs_elements | ALL | NULL | NULL | NULL | NULL | 40 | NULL | 100 | NULL | Table function: json_table
7 | DEPENDENT SUBQUERY | ajs_elements | ALL | NULL | NULL | NULL | NULL | 40 | NULL | 100 | NULL | Table function: json_table
4 | DEPENDENT SUBQUERY | __member | ALL | NULL | NULL | NULL | NULL | 40 | 3.50 | 100 | 28.57 | Table function: json_table; Using where
6 | DEPENDENT SUBQUERY | ajs_elements | ALL | NULL | NULL | NULL | NULL | 40 | NULL | 100 | NULL | Table function: json_table
5 | DEPENDENT SUBQUERY | ajs_elements | ALL | NULL | NULL | NULL | NULL | 40 | NULL | 100 | NULL | Table function: json_table
```

</details>
