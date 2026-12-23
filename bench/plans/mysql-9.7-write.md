# 9.7: Writes

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>write:one:update:bare</code>: declared index not used</summary>

```sql
UPDATE /*+ NO_MERGE(`t1`) */ `nested-bench__reviews` AS `w0` JOIN (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`rating`, `t0`.`bookTitle`, `t0`.`bookHeading`, `t0`.`_extra` FROM `nested-bench__reviews` AS `t0` WHERE (`t0`.`_instance` = 'bench') AND (`t0`.`_id` = 'review-054321') FOR UPDATE) AS `t1` ON `w0`.`_instance` = `t1`.`_instance` AND `w0`.`_id` = `t1`.`_id` SET `w0`.`rating` = CAST(1 AS DOUBLE) WHERE (NOT (`w0`.`rating` <=> CAST(1 AS DOUBLE)))
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | system | NULL | NULL | NULL | 1 | 100 | NULL
1 | UPDATE | w0 | const | PRIMARY | PRIMARY | 2564 | 1 | 100 | NULL
2 | DERIVED | t0 | const | PRIMARY | PRIMARY | 2564 | 1 | 100 | NULL
```

</details>

<details><summary><code>write:hundred:insert:bare</code>: declared index not used</summary>

```sql
INSERT INTO `nested-bench__reviews` (`_id`, `_instance`, `rating`, `bookTitle`, `bookHeading`, `_extra`) VALUES ('review-extra-0', 'bench', CAST(1 AS DOUBLE), 'titre 000000', 'intitulé 000000', JSON_OBJECT()), ('review-extra-1', 'bench', CAST(2 AS DOUBLE), 'titre 087081', 'intitulé 079651', JSON_OBJECT()), ('review-extra-2', 'bench', CAST(3 AS DOUBLE), 'titre 074162', 'intitulé 059302', JSON_OBJECT()), ('review-extra-3', 'bench', CAST(4 AS DOUBLE), 'titre 061243', 'intitulé 038953', JSON_OBJECT()), ('review-extra-4', 'bench', CAST(5 AS DOUBLE), 'titre 048324', 'intitulé 018604', JSON_OBJECT()), ('review-extra-5', 'bench', CAST(1 AS DOUBLE), 'titre 035405', 'intitulé 098255', JSON_OBJECT()), ('review-extra-6', 'bench', CAST(2 AS DOUBLE), 'titre 022486', 'intitulé 077906', JSON_OBJECT()), ('review-extra-7', 'bench', CAST(3 AS DOUBLE), 'titre 009567', 'intitulé 057557', JSON_OBJECT()), ('review-extra-8', 'bench', CAST(4 AS DOUBLE), 'titre 096648', 'intitulé 037208', JSON_OBJECT()), ('review-extra-9', 'bench', CAST(5 AS DOUBLE), 'titre 083729', 'intitulé 016859', JSON_OBJECT()), ('review-extra-10', 'bench', CAST(1 AS DOUBLE), 'titre 070810', 'intitulé 096510', JSON_OBJECT()), ('review-extra-11', 'bench', CAST(2 AS DOUBLE), 'titre 057891', 'intitulé 076161', JSON_OBJECT()), ('review-extra-12', 'bench', CAST(3 AS DOUBLE), 'titre 044972', 'intitulé 055812', JSON_OBJECT()), ('review-extra-13', 'bench', CAST(4 AS DOUBLE), 'titre 032053', 'intitulé 035463', JSON_OBJECT()), ('review-ext …(10000 chars)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | INSERT | nested-bench__reviews | ALL | NULL | NULL | NULL | NULL | NULL | NULL
```

```sql
DELETE /*+ NO_MERGE(`t1`) */ `w0` FROM `nested-bench__reviews` AS `w0` JOIN (SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`rating`, `t0`.`bookTitle`, `t0`.`bookHeading`, `t0`.`_extra` FROM `nested-bench__reviews` AS `t0` WHERE (`t0`.`_instance` = 'bench') AND (`t0`.`_id` IN ('review-extra-0', 'review-extra-1', 'review-extra-2', 'review-extra-3', 'review-extra-4', 'review-extra-5', 'review-extra-6', 'review-extra-7', 'review-extra-8', 'review-extra-9', 'review-extra-10', 'review-extra-11', 'review-extra-12', 'review-extra-13', 'review-extra-14', 'review-extra-15', 'review-extra-16', 'review-extra-17', 'review-extra-18', 'review-extra-19', 'review-extra-20', 'review-extra-21', 'review-extra-22', 'review-extra-23', 'review-extra-24', 'review-extra-25', 'review-extra-26', 'review-extra-27', 'review-extra-28', 'review-extra-29', 'review-extra-30', 'review-extra-31', 'review-extra-32', 'review-extra-33', 'review-extra-34', 'review-extra-35', 'review-extra-36', 'review-extra-37', 'review-extra-38', 'review-extra-39', 'review-extra-40', 'review-extra-41', 'review-extra-42', 'review-extra-43', 'review-extra-44', 'review-extra-45', 'review-extra-46', 'review-extra-47', 'review-extra-48', 'review-extra-49', 'review-extra-50', 'review-extra-51', 'review-extra-52', 'review-extra-53', 'review-extra-54', 'review-extra-55', 'review-extra-56', 'review-extra-57', 'review-extra-58', 'review-extra-59', 'review-extra-60', 'review-extra-61', 'review-extra-62', 'review-extra-63', 'review-extra-64', 'r …(2250 chars)
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | PRIMARY | <derived2> | ALL | NULL | NULL | NULL | 100 | 100 | NULL
1 | DELETE | w0 | eq_ref | PRIMARY | PRIMARY | 2564 | 1 | 100 | NULL
2 | DERIVED | t0 | range | PRIMARY | PRIMARY | 2564 | 100 | 100 | Using where
```

</details>
