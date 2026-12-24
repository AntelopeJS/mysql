---
title: One database per instance
description: Reference for instanceDatabases, the external mode setting that makes each schema instance a database of the server, on PostgreSQL, MySQL, MariaDB and SQL Server.
mode: reference
---

Some applications keep each tenant in a database of its own. The tenants' databases hold the same tables, and a central database lists the tenants. With `instanceDatabases`, a schema instance of an [external instance](./external-mode.md) names one of those databases:

```typescript fragment
{
    mode: "external",
    url: "postgres://dms_reader@db:5432/tenant_template",
    instanceDatabases: {
        database: "tenant-{instance}",
        list: { database: "central", query: "SELECT id FROM tenants" },
        maxOpenPools: 10,
        poolIdleMs: 60000,
    },
}
```

`schema.instance("acme").table("orders")` then reads the database `tenant-acme`, on the server and with the account of `url`. The default instance reads the database of `url`.

| Key             | Default               | What it sets                                                                                   |
| --------------- | --------------------- | ---------------------------------------------------------------------------------------------- |
| `database`      | none, required        | The name of an instance's database. `{instance}` stands for the instance id, and must be there |
| `list.query`    | none, required        | A statement whose first column answers one instance id a row                                   |
| `list.database` | the database of `url` | The database `list.query` runs in                                                              |
| `maxOpenPools`  | `10`                  | How many databases may have a pool open at once, the one of `url` left out                     |
| `poolIdleMs`    | `60000`               | How long a database keeps its pool after its last statement                                    |

The setting is refused in owned mode, where every instance is in the database of `url`. It is also refused on SQLite, whose URL names one file and no server.

## Which instances exist

- `listInstances` runs `list.query` and answers its ids. A row that holds SQL NULL names none.
- **An id that `list.query` does not answer is refused before anything connects**, so an id a caller sends never becomes the name of an arbitrary database.
- The module keeps the list for 30 seconds. It reads the list again for an id that is not in it, at most once a second. A tenant you add is served at its first query, and one you remove is refused at the latest 30 seconds later.
- `createInstance` and `destroyInstance` stay refused.

## Every database holds the same tables

Registration reads the catalog of the database of `url`, once, and the module writes every statement from it. Before the first statement in an instance's database, the module looks up each table of the schema there. It refuses the instance when a table or a column is missing, when a column has another type, or when a table has another key. The message names the database and every difference. Extra columns and tables do not count, and the other instances keep answering.

A refused database is looked at again after 30 seconds. One that passed is looked at again once no statement used it for `poolIdleMs`.

## One statement reads one database

A query whose joins or subqueries name two instances is refused, and so is `CROSS_INSTANCE`. The [catalog](./external-mode.md#the-catalog) describes the database of `url` only.

## Pools on PostgreSQL and SQL Server

A connection to PostgreSQL or to SQL Server reads one database, so each instance database gets a pool of its own on its first use, with the options of `pool`. The server sees at most `maxOpenPools` times `pool.max` connections for instances, or `pool.connectionLimit` on SQL Server, beside those of the pool of `url`.

- With `maxOpenPools` pools open, a statement for another database closes the pool that has been idle longest and takes its place.
- The pool that takes the place opens once the other has closed its connections. When the server has not closed its side of them after 5 seconds, the module cuts them and logs a warning.
- `maxOpenPools` counts the pools the module holds. SQL Server may list a session a few milliseconds after its connection closed, and at times for 200 ms, so its views can show the databases of more pools for that long.
- While every pool is in use, the statement waits. It fails after 30 seconds with a message that names the setting. A cursor uses its pool until you have read it to its end or closed it.
- `list.database` takes one of the pools while `list.query` runs there.

## Databases on MySQL and MariaDB

A connection to MySQL or MariaDB reads every database of the server, so instances use the pool of `url`, and `maxOpenPools` has no effect.

A schema id names a database there. `instanceDatabases` replaces the database of `url` with the one of the instance, so `url` must name a database, and only the schema of that name has instances. A named instance of another schema is refused.

## What the account needs

Give the account the [grants of external mode](./external-mode.md#the-account-to-connect-with) in every instance database, and `SELECT` on what `list.query` reads. On PostgreSQL it also needs `CONNECT` on each database, and on SQL Server a user in each.

## What is refused

| What you did                                       | Message                                                                                                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Set it in owned mode                               | `instanceDatabases cannot be set with mode "owned": an owned instance keeps every schema instance in the database of its url`                                |
| Set it on SQLite                                   | `instanceDatabases cannot be set on SQLite: its url names one database file, and no server that holds others`                                                |
| Left `{instance}` out of `database`                | `instanceDatabases.database must be a database name holding {instance}, received {value}`                                                                    |
| Left `list.query` out                              | `instanceDatabases.list.query must be a statement answering one instance id a row: without it an id could name any database of the server`                   |
| Read an instance that `list.query` does not answer | `Instance '{id}' is not one that instanceDatabases.list.query answers, so it names no database`                                                              |
| Read an instance whose tables differ               | `Instance '{id}' reads database '{database}', which does not hold schema '{schema}' as it was registered: {differences}`                                     |
| Named two instances in one query                   | `A query reads instance '{id}' and instance '{other}': with instanceDatabases every instance is a database of its own, and one statement reads one database` |
| Read `CROSS_INSTANCE`                              | `A query cannot read CROSS_INSTANCE: with instanceDatabases every instance is a database of its own, and one statement reads one database`                   |
| Waited 30 seconds for a pool                       | `no instance pool became free in 30000 ms: the {maxOpenPools} that instanceDatabases.maxOpenPools allows are all in use, …`                                  |
