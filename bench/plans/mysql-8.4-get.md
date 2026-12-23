# 8.4: Rows by id or by an indexed title

The statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once. Back to [RESULTS.md](../RESULTS.md).

<details><summary><code>get:id:get:bare</code>: declared index not used</summary>

```sql
SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`category`, `t0`.`title`, `t0`.`_extra` FROM `nested-bench__books_bare` AS `t0` WHERE (`t0`.`_instance` = 'bench') AND (`t0`.`_id` = 'book-054321')
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | const | PRIMARY | PRIMARY | 2564 | 1 | 100 | NULL

EXPLAIN ANALYZE
-> Rows fetched before execution  (cost=0..0 rows=1) (actual time=187e-6..263e-6 rows=1 loops=1)

```

</details>

<details><summary><code>get:title:getAll:indexed</code>: declared index titleFr</summary>

```sql
SELECT `t0`.`_id`, `t0`.`_instance`, `t0`.`category`, `t0`.`title`, `t0`.`_extra` FROM `nested-bench__books_indexed` AS `t0` WHERE (`t0`.`_instance` = 'bench') AND (`t0`.`__k_title_fr_25b64d40` IN (LEFT('titre 000000', 640), LEFT('titre 007919', 640), LEFT('titre 015838', 640), LEFT('titre 023757', 640), LEFT('titre 031676', 640), LEFT('titre 039595', 640), LEFT('titre 047514', 640), LEFT('titre 055433', 640), LEFT('titre 063352', 640), LEFT('titre 071271', 640), LEFT('titre 079190', 640), LEFT('titre 087109', 640), LEFT('titre 095028', 640), LEFT('titre 002947', 640), LEFT('titre 010866', 640), LEFT('titre 018785', 640), LEFT('titre 026704', 640), LEFT('titre 034623', 640), LEFT('titre 042542', 640), LEFT('titre 050461', 640)) AND (CASE WHEN (JSON_TYPE(JSON_EXTRACT(`t0`.`title`, '$."fr"')) IN ('STRING' COLLATE utf8mb4_bin)) THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(`t0`.`title`, '$."fr"')) AS CHAR) END) IN ('titre 000000', 'titre 007919', 'titre 015838', 'titre 023757', 'titre 031676', 'titre 039595', 'titre 047514', 'titre 055433', 'titre 063352', 'titre 071271', 'titre 079190', 'titre 087109', 'titre 095028', 'titre 002947', 'titre 010866', 'titre 018785', 'titre 026704', 'titre 034623', 'titre 042542', 'titre 050461'))
```

```text
EXPLAIN FORMAT=TRADITIONAL
id | select_type | table | type | possible_keys | key | key_len | rows | filtered | Extra
1 | SIMPLE | t0 | range | PRIMARY,titleFr,internalTitleFr | titleFr | 3077 | 20 | 100 | Using where

EXPLAIN ANALYZE
-> Filter: ((t0._instance = 'bench') and (t0.__k_title_fr_25b64d40 in (<cache>(left('titre 000000',640)),<cache>(left('titre 007919',640)),<cache>(left('titre 0…
    -> Index range scan on t0 using titleFr over (_instance = 'bench' AND __k_title_fr_25b64d40 = 'titre 000000') OR (_instance = 'bench' AND __k_title_fr_25b64…

```

</details>
