---
title: External mode on PostgreSQL
description: Reference for what external mode does on PostgreSQL alone, from value types and keys to writes, the account and its grants, and the catalog.
mode: reference
---

This page lists what [external mode](./external-mode.md) does on PostgreSQL that it does not do on MySQL and MariaDB. Everything on that page that it does not name as specific to MySQL and MariaDB holds on PostgreSQL too.

```typescript fragment
{
    mode: "external",
    url: "postgres://dms_reader@client-db:5432/erp",
}
```

## Relations

The schema id is the PostgreSQL schema, and the table id is a table, a partitioned table, a view, a materialized view or a foreign table. The module quotes names with double quotes, as in `"sales"."accounts"`. Registration reads `pg_catalog` and runs no statement on the relation.

A column whose type is a domain reads as the type under the domain.

## Values

| Declared        | Columns it reads                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `string`        | `text`, `varchar`, `char`, `name`, `citext`, `uuid`, enums, `inet`, `cidr`, `macaddr`, `macaddr8`, `time`, `timetz`, `smallint`, `integer`, `bigint` and `numeric` |
| `number`        | `smallint`, `integer`, `bigint`, `numeric`, `real` and `double precision`                                                                                          |
| `boolean`       | `boolean`                                                                                                                                                          |
| `date`          | `timestamp with time zone`, `timestamp without time zone` and `date`                                                                                               |
| `object`, `any` | `jsonb` and `json`                                                                                                                                                 |
| a list          | an array, as listed below                                                                                                                                          |

A list of strings reads an array of `text`, `varchar`, `name`, `citext` or `uuid`. A list of numbers reads an array of an integer type, `numeric`, `real` or `double precision`. A list of booleans reads `boolean[]`, and a list of objects `jsonb[]`. An array column is readable and not writable.

Registration accepts these pairings with a warning:

| Declared | Column                        | Warning                                                                                  |
| -------- | ----------------------------- | ---------------------------------------------------------------------------------------- |
| `number` | `bigint`                      | a bigint beyond 2^53 loses precision as a number; declare it string to read it exactly   |
| `number` | `numeric`                     | a numeric loses precision as a number; declare it string to read it exactly              |
| `number` | `real`                        | a real widened to a number is not the decimal it was written as                          |
| `date`   | `timestamp with time zone`    | microseconds are truncated to milliseconds                                               |
| `date`   | `timestamp without time zone` | a timestamp without time zone is read as UTC; microseconds are truncated to milliseconds |
| `object` | `json`                        | json is read as jsonb: duplicate keys, key order and whitespace are not kept             |

An array of `bigint`, `numeric` or `real` read as a list of numbers warns as its element does.

- A value compared with a `uuid`, an enum, `inet` or another column read through its text is cast to the column's type only where the server takes it as input. A malformed uuid or an unknown enum label matches nothing.
- Equality with an integer column matches only a whole number in range. An ordering with a fraction rounds toward the operator, so `n > 5.5` reads as `n > 5`.
- An enum compares and sorts in its declared order.
- A comparison with a `citext` column ignores case, as the column does.

## Keys

A key column may be text, `char`, `citext`, `uuid`, an enum, a type read through its text, an integer, `numeric`, `boolean`, a date or a timestamp. A `real`, `double precision`, `json`, `jsonb` or array column is never part of a key. A unique index counts as a key only when it is valid, has no `WHERE` and keys on columns only.

A `timestamp with time zone` key reads as the server spells it in UTC, such as `"2026-01-01 10:00:00.123456+00"`.

A view and a foreign table have no key. A declared index counts as serving a read only when it is a valid btree index without a `WHERE` and without an expression.

## Writing

- An `insert` that leaves out a key column that the database fills answers the key it generated, whatever fills it: an identity column, a `serial` or a `DEFAULT` such as `gen_random_uuid()`.
- The database fills generated columns and identity columns `GENERATED ALWAYS`. An array column is read-only in this version. `update` and `replace` ignore a value for any of them, and `insert` refuses it.
- Before it writes, the module asks the server whether each value is valid input for its column, with `pg_input_is_valid`. That covers a string too long for `varchar(n)` or `char(n)`, a malformed uuid, an unknown enum label, and a number beyond `numeric(p,s)`. It checks that a number for an integer column is whole and in range. A value that does not fit refuses the write with `Field '{path}' cannot hold {value}: the column is {type}`.
- PostgreSQL text holds no NUL character, so a key part cannot hold one.

## The account and its grants

Give the account `USAGE` on the schema, `SELECT` on what it reads, the writes it should make, and `USAGE` on the sequences that fill its keys:

```sql
CREATE ROLE dms_client LOGIN PASSWORD '…';
GRANT USAGE ON SCHEMA sales TO dms_client;
GRANT SELECT ON ALL TABLES IN SCHEMA sales TO dms_client;
GRANT INSERT, UPDATE, DELETE ON sales.orders, sales.customers TO dms_client;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA sales TO dms_client;
```

The module reads what the account may do with `has_table_privilege`. That counts a privilege granted to the account, to `PUBLIC`, or to a role the account inherits. A relation in a schema the account has no `USAGE` on is one the account cannot see. A relation the account may `SELECT` on some columns only is not readable as a whole.

## The catalog

- `Info` answers the engine `postgresql`, `current_database()` as the database and `current_user` as the role.
- A relation's kind is `table`, `partitioned`, `view`, `materialized` or `foreign`. The catalog lists a partitioned table once, and none of its partitions.
- A relation's row estimate is the server's statistics once `ANALYZE` has run, and its live tuples before then. A partitioned table's estimate is the sum of its partitions'. A view's estimate comes from its plan.
- A column is an identity `always` or `by default` as `GENERATED ALWAYS` or `GENERATED BY DEFAULT` declares it. A `serial` column is no identity.
- A profile's transaction is a `BEGIN READ ONLY` whose timeouts are `SET LOCAL`. Each measure runs under a savepoint, so a measure that fails leaves the others running. The connection goes back to the pool afterwards.
- A measure's failure `code` is the server's SQLSTATE, such as `25006` for a write in a read-only transaction.
- A table, a partitioned table or a materialized view estimated above one million rows is sampled with `TABLESAMPLE SYSTEM`, the same blocks every time. A view or a foreign table above that size is read up to its first 100,000 rows.
- The range of an enum column follows the enum's label order, also through a domain over an enum.
- A profile reads no value from `pg_stats`.
