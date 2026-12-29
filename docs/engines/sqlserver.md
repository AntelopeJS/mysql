---
title: SQL Server
description: Reference for running on Microsoft SQL Server, from the URL and the account to storage, indexes, queries, change feeds, external mode and limits.
mode: reference
---

This page lists what the module does differently on Microsoft SQL Server. It runs on the versions 2017, 2019, 2022 and 2025. The module connects through [`tedious`](https://tediousjs.github.io/tedious/), and loads it for a SQL Server URL only.

The database needs compatibility level 130 or higher, because SQL Server reads JSON from that level on. `construct` refuses a lower one, and names the statement that raises it.

## The URL and the options

```typescript fragment
{
    url: "sqlserver://app@localhost:1433/my_project?trustServerCertificate=true",
    pool: { connectionLimit: 20 },
}
```

`mssql://` names SQL Server too. The port is 1433 when the URL gives none. The URL takes these parameters, whatever their case, and `construct` refuses any other:

| Parameter                | What it sets                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `encrypt`                | `true` (default) for TLS, `false` for none, or `strict` for TLS from the first byte, which SQL Server 2022 and later take |
| `trustServerCertificate` | `true` accepts any certificate. With `false`, the default, the machine must trust the authority that signed it            |
| `instanceName`           | A named instance. The module asks the server's SQL Server Browser service for its port, so leave the port out of the URL  |
| `appName`                | The name the server shows for the connection. Defaults to `@antelopejs/sql`                                               |
| `domain`                 | A Windows domain. The user and the password of the URL then sign in with NTLM                                             |

The container images of SQL Server sign their own certificate. A connection to one needs `trustServerCertificate=true`.

`pool` takes `connectionLimit`, 10 by default, and the options of `tedious` that say how a server is reached: `appName`, `authentication`, `cancelTimeout`, `connectTimeout`, `connectionRetryInterval`, `connector`, `cryptoCredentialsDetails`, `encrypt`, `instanceName`, `localAddress`, `maxRetriesOnTransientErrors`, `multiSubnetFailover`, `packetSize` (16,383 bytes by default), `readOnlyIntent`, `serverName`, `trustServerCertificate` and `workstationId`. To sign in with Microsoft Entra, set `pool.authentication`. It replaces the user and the password of the URL. Any other setting of the URL wins over the same one in `pool`.

`construct` refuses these settings:

| Setting                                       | Message                                                                                                                                      |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| A `pool` option that is not in the list above | `pool.{options} cannot be set on SQL Server, which takes {list}`                                                                             |
| A `connectionLimit` that is not above 0       | `pool.connectionLimit must be a positive safe integer, received {value}`                                                                     |
| A URL parameter that is not in the table      | `The URL's parameter '{name}' names no setting of SQL Server, which takes encrypt, trustServerCertificate, instanceName, appName and domain` |
| A flag of the URL with another value          | `The URL's {name} must be true or false, received '{value}'`                                                                                 |
| A URL with no host                            | `The URL names no server: write sqlserver://<host>/<database>`                                                                               |

`cursorBatchSize` is 1,000 rows and `changePollIntervalMs` is 100 ms. `statementTimeoutMs` bounds reads and writes. A cursor and schema convergence run without it.

## What the account needs

An owned instance creates its tables in the default schema of its user. The roles `db_ddladmin`, `db_datareader` and `db_datawriter` hold every right it needs there.

**Let the database keep versions of its rows.** Without them, a read waits for each write that is open on the rows it reads. Unless `READ_COMMITTED_SNAPSHOT` is on, an owned instance turns `ALLOW_SNAPSHOT_ISOLATION` on when it starts, which needs `ALTER` on the database. When the account lacks that right, the module logs a warning and starts. Have the owner of the database run this statement once:

```sql
ALTER DATABASE CURRENT SET ALLOW_SNAPSHOT_ISOLATION ON;
```

A read outside a transaction then sees the last committed version of each row, at one moment for the whole statement. A database with `READ_COMMITTED_SNAPSHOT` on needs nothing more. An external instance never changes the setting.

## Storage layout

```sql
CREATE TABLE [shop__items] (
  [_id]       nvarchar(322) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [_instance] nvarchar(128) COLLATE Latin1_General_100_BIN2 NOT NULL,
  [name]      nvarchar(max) COLLATE Latin1_General_100_BIN2 NULL,
  [price]     float NULL,
  [paid]      bit NULL,
  [at]        datetime2(3) NULL,
  [tags]      nvarchar(max) COLLATE Latin1_General_BIN2 NULL,  -- declared "string[]"
  [title]     nvarchar(max) COLLATE Latin1_General_BIN2 NULL,  -- declared "object"
  [_extra]    nvarchar(max) COLLATE Latin1_General_BIN2 NOT NULL DEFAULT N'{}',
  PRIMARY KEY CLUSTERED ([_instance], [_id])
);
```

- **A table is named `<schemaPrefix><schemaId>__<tableId>`**, in the default schema of the account. Its extended property `antelopejs` names [the schema that owns it](../storage.md#two-schemas-that-reach-one-table-name). A name longer than 128 characters is cut, and ends in a digest of it.
- **Column names compare in the database's collation**, which may read two as one, such as `mood😀` and `mood🎉`. Registration then fails, and names both.
- **An `_id` holds 322 characters and an instance id 128.** The two fill the 900 bytes that SQL Server gives a clustered key.
- **An instance id cannot end in a space.** SQL Server compares texts without the spaces at their end, so the module refuses such an id in every query, feed, `createInstance` and `destroyInstance`, with `The instance id "{id}" ends in a space, …`.
- **JSON is text**, on every version. The module writes the keys of each object in the order of their UTF-16 units, so two objects with the same members have the same text.
- **A `date` holds the years 1 to 9999**, to the millisecond, in UTC. A write of a date outside them fails.
- **The module's own tables start with `__antelope_`.** `__antelope_instances` is the instance registry. `__antelope_changes` and `__antelope_change_reaped` belong to change feeds.

## Indexes

SQL Server keys an index on columns, and on no text of any length. So each part of an index that is not a declared number, boolean or date, or `_id`, is one or two computed columns named `__k_<field>_<digest>`, as [on MySQL](../indexes.md#key-columns). The extended property `antelopejs` of a computed column or an index holds its definition, and tells the module that it made it.

- **Declare an index on a nested field that a query filters, sorts, groups or joins by.** JSON is text here, so without an index the server parses the document of every row. Over a large table, that can take more than twice as long as on PostgreSQL. A page of 20 rows out of 100,000, sorted by a nested field, takes 2 ms through an index and 200 to 390 ms without one.
- **No index serves a sort after a `map`**, which reads every row. Sort first where you can.
- **A page that one index sorts and another filters is planned on every run**, which takes 3 to 7 ms.
- An index entry spans at most 1,700 bytes, which is 850 characters. An index over a longer text keys on its first characters, and the query compares the whole text. A `unique` index refuses a value that is too long for it.
- **A string of more than 4,000 characters under an indexed JSON path fails the write.** SQL Server cannot read a longer one in a computed column, and answers `String value in the specified JSON path would be truncated`. A declared `string` field has no such limit.
- A `unique` index ends in one more computed column, `__k_<index>_apart_<digest>`. It keeps rows that lack a field of the key apart, because SQL Server takes two NULLs for equal.
- **Texts that differ only in the spaces at their end are one key**, in a `unique` index and in `_id`. A query tells such texts apart.
- **There is no `multi` index over a list or an object.** Registration logs a warning and leaves it out. An `includes` or a `getAll` on a list then reads every row of the instance.
- **A statement of another program can fail with error 1205 while the module builds an index**, when the server plans the statement as the build ends. Run it again, as the module does with its own.
- The Enterprise and Developer editions build an index while others write to its table. On the Standard and Express editions, writes to that table wait for the build.

## Schema convergence

The [table of changes](../storage.md#schema-convergence) holds. Tables, columns and backfills converge in one transaction, so a stop part way leaves nothing behind.

Under `destructive`, the module adds a column of the new type, copies the values, drops the old column and renames the new one, in the same transaction. The column then stands last in the table. A value that the new type cannot hold fails the registration, and the table stays as it was.

## What queries answer

| Behaviour                                                | On SQL Server                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A declared field with no value                           | The key is absent, as on MySQL and MariaDB                                                                                                                                                                                                                                                                                 |
| NULL in an ascending sort                                | First                                                                                                                                                                                                                                                                                                                      |
| Rows that no `orderBy` sorts                             | In no fixed order. The first page may hold any of them                                                                                                                                                                                                                                                                     |
| Order of a text that starts another                      | A sort, a range, `min` and `max` compare the shorter as if spaces followed it. `"a"` and `"a "` sort as equal, and `"a\tb"` before `"a"`, since a tab stands before a space. `eq` tells them apart                                                                                                                         |
| Text comparison                                          | By UTF-16 unit, as JavaScript compares strings, and case-sensitive                                                                                                                                                                                                                                                         |
| Values of mixed kinds in one sort                        | Absent, null, numbers, strings, `false`, `true`, arrays, objects                                                                                                                                                                                                                                                           |
| `-0` inside a list or an object, or in an undeclared key | Reads back as `0`                                                                                                                                                                                                                                                                                                          |
| A number closer to 0 than 2.2e-308                       | Reads back as it was written inside a list or an object, and counts as `0` in a comparison or a sum                                                                                                                                                                                                                        |
| A computed number inside a list or an object             | Has the text JavaScript gives it, so the list equals the same one sent or stored. Some have a text with another last digit, which reads as the same number: about one in 60 below 1e-7 or past 1e21, one in 250 from 1000 to 1e15, and one in 20 between 1e15 and 1e21. Such a list equals only one that is computed again |
| A list that version 0.3.0 or older computed and stored   | Reads the same, and keeps a longer text, such as `3.3333333333333335e+000`, until you write it again. It equals no list sent or computed until then                                                                                                                                                                        |
| A text with an offset past 14 hours, such as `+15:00`    | Is no date                                                                                                                                                                                                                                                                                                                 |
| A key that another program stored twice in one object    | A read of the key answers the first member, also after a `merge`, which keeps both. A filter that no index serves reads the first member that the object spells without an escape. The whole object keeps the last                                                                                                         |
| `match`                                                  | [As the next section says](#regular-expressions). A declared number, boolean or date matches its text                                                                                                                                                                                                                      |
| A date part in a named time zone                         | Read from the time zone data of Node.js, since SQL Server knows Windows names only. An unknown zone fails the query. A date before 1900 or after 2100 takes the offset of the nearest known date                                                                                                                           |
| `includes` on a value that is not a list                 | Finds nothing                                                                                                                                                                                                                                                                                                              |
| `without` over an array                                  | `null`                                                                                                                                                                                                                                                                                                                     |

### Regular expressions

SQL Server 2025 has regular expressions, in a database of compatibility level 170. The module translates a literal pattern for them. They have no lookaround and no back reference, so the server refuses a pattern that uses one.

On an older server or a lower level, the module writes a literal pattern as `LIKE` tests. It takes alternatives, groups, character classes, `^`, `$`, counted repetitions, `.*`, and one repeated class in a pattern bound at both ends, such as `^[a-z]+$`. A leading `(?i)` ignores case. The module refuses any other pattern with an error that names what it cannot test. A pattern computed from a value needs regular expressions, and only its first 4,000 characters count.

## Writes

A write runs at READ COMMITTED and locks each row before it computes from it. An `insert` with a conflict mode is one `MERGE`, or one for each set of fields that the documents name under `conflict: "update"`. It also locks the keys that do not exist yet, so two writers of one new key leave one row. A write that waits 250 ms for the rows of another, or that SQL Server ends to break a deadlock, runs again. Such writes of one table go one after the other, whichever process sent them.

An atomic mutation and an `insert` without a conflict mode take no such turns. When SQL Server ends one to break a deadlock, it runs again at once, up to five times in all. It cannot apply twice: SQL Server rolls the whole transaction of the deadlocked one back before it reports the error, and each of these writes is one transaction. The new run tests the condition of an atomic mutation on the row as it then stands.

An `insert` of many constant documents binds them as one argument, and so does a `getAll` of many keys on a table the module owns, so neither has a limit on their number. A `getAll` on a list field, or in external mode, binds each key, and an `insert` in which a document holds a computed value binds each value. The server refuses a statement that binds over 2,100.

## Change feeds

The first feed on a table creates three triggers on it, one each for inserts, updates and deletes. Each adds one row per changed row to `__antelope_changes`, in the transaction of the write. [What every engine guarantees](../change-feeds.md#what-every-engine-guarantees) holds, with one exception:

- **A long transaction delays every feed of the database.** SQL Server numbers a logged row as it is written, and tells only the lowest number that an open transaction still holds. A feed reads up to that number, so no event is lost and none arrives twice. A transaction that wrote to a watched table and stays open holds back every event numbered after its first one, until it ends.
- The changes of one statement arrive in the order of their `_id`, and not in the order the statement named them.
- A write of this process wakes its feeds at once. For a write of another process, one more connection asks the server for that lowest number every `changePollIntervalMs` while a feed is open.
- The log is a table of the database. A restart of the server keeps it, and [retention](../change-feeds.md#retention) empties it.
- Any program that writes a watched table fires the triggers, so its changes reach the feeds too. `TRUNCATE TABLE` fires none.

## External mode

[External mode](../external-mode.md) serves the tables of a database that the module does not own:

```typescript fragment
{
    mode: "external",
    url: "sqlserver://dms_reader@client-db:1433/erp",
}
```

The schema id is the SQL Server schema, such as `dbo`, and the table id is a table, a partitioned table, an external table or a view.

### Values

| Declared                | Columns it reads                                                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `string`                | `char`, `varchar`, `nchar`, `nvarchar`, `text`, `ntext`, `uniqueidentifier`, `time`, `xml`, `tinyint`, `smallint`, `int`, `bigint`, `decimal`, `numeric`, `money` and `smallmoney` |
| `number`                | `tinyint`, `smallint`, `int`, `bigint`, `decimal`, `numeric`, `money`, `smallmoney`, `real` and `float`                                                                            |
| `boolean`               | `bit`                                                                                                                                                                              |
| `date`                  | `date`, `datetime`, `smalldatetime`, `datetime2` and `datetimeoffset`                                                                                                              |
| `object`, `any`, a list | `json`, and a text column with a check that holds it to JSON, such as `CHECK (ISJSON(meta) = 1)`                                                                                   |

Registration accepts these pairings with a warning:

| Declared                | Column                                      | Warning                                                                                  |
| ----------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `number`                | `bigint`                                    | a bigint beyond 2^53 loses precision as a number; declare it string to read it exactly   |
| `number`                | `decimal`, `numeric`, `money`, `smallmoney` | a decimal loses precision as a number; declare it string to read it exactly              |
| `number`                | `real`                                      | a real widened to a number is not the decimal it was written as                          |
| `date`                  | `datetime`, `smalldatetime`, `datetime2`    | SQL Server keeps no time zone with it, and it is read as UTC                             |
| `date`                  | `datetime2`, `datetimeoffset` past 3 digits | microseconds are truncated to milliseconds                                               |
| `object`, `any`, a list | JSON                                        | a list or an object compares by its text, so by the order of its keys and its spaces too |

- A comparison with a text column uses the collation of the column, so its index serves the comparison. In a collation that ignores case, `eq("vase")` matches `Vase`.
- A `text`, an `ntext` or an `xml` column has no order and no index. It is never part of a key.
- A `uniqueidentifier` reads in lower case, and takes either case in a comparison.
- A write to a JSON column whose value did not change leaves the column as it was, with its spaces and the order of its keys. The module compares the two by value down to 8 levels, and by text below.
- The database fills computed columns, identity columns and `rowversion` columns. `update` and `replace` ignore a value for any of them, and `insert` refuses it.
- An `insert` that leaves out a key column answers the key that the database gave it, whether an identity or a `DEFAULT` such as `NEWID()` fills it. That holds on a table with triggers too.

### The account and its grants

```sql
CREATE LOGIN dms_client WITH PASSWORD = '…';
CREATE USER dms_client FOR LOGIN dms_client;
GRANT SELECT, VIEW DEFINITION ON SCHEMA::sales TO dms_client;
GRANT INSERT, UPDATE, DELETE ON sales.orders TO dms_client;
```

SQL Server shows an account the checks and the defaults of a table only with `VIEW DEFINITION`. Without it, the module cannot tell a JSON column from a text one. The module reads the other rights with `HAS_PERMS_BY_NAME`, which counts a right that reaches the account through a role.

A sorted page ends its sort with the primary key. An index holds that key only where the key is clustered, as it is by default. On a table with another clustered index, or with none, a page of a sort reads every row.

### The catalog

- `Info` answers the engine `sqlserver`, `DB_NAME()` as the database and `USER_NAME()` as the role.
- A table's row estimate is the count that SQL Server keeps for its partitions. A view has none.
- The comment of a relation or a column is its extended property `MS_Description`.
- A profile runs in a transaction that is rolled back, because SQL Server has none that only reads. The client stops a measure at its time limit.
- A table above one million rows is sampled with `TABLESAMPLE SYSTEM`, the same pages every time.
- A measure's failure `code` is the number of the server's error.

## The connection probe

[The probe](../probe.md) signs in with the user and the password of the URL. `user` is `USER_NAME()`, the user of the database that the login maps to. `canWrite` counts a right to create a table in some schema of the database. The probe reads these rights and creates nothing.

| What went wrong                                         | Answer                                                                    |
| ------------------------------------------------------- | ------------------------------------------------------------------------- |
| The server refuses the user or the password             | `refused` with `credentials`                                              |
| The database does not exist, or is closed to the user   | `refused` with `database`. SQL Server gives one error for the two         |
| The machine does not trust the certificate              | `refused` with `other`, and a message that names `trustServerCertificate` |
| The URL holds a parameter that the module does not take | `refused` with `other`                                                    |
| No server answers                                       | `unreachable`                                                             |

## Limits

- **An open transaction holds back every change feed of its database**, as [Change feeds](#change-feeds) explains. Keep the transactions that write to watched tables short.
- **A read waits for open writes** in a database that keeps no versions of its rows. See [What the account needs](#what-the-account-needs).
- **`match` takes fewer patterns before SQL Server 2025**, as [Regular expressions](#regular-expressions) lists.
- A string under an indexed JSON path holds at most 4,000 characters.
- There is no `multi` index over a list or an object, as [Indexes](#indexes) explains.
- Azure SQL Database and Azure SQL Managed Instance are not tested.
