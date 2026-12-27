# Documentation

Reference for `@antelopejs/sql`, the PostgreSQL, MySQL, MariaDB, SQLite and SQL Server backend of AntelopeJS. The [root README](../README.md) covers installing the module and running a first query. The pages below hold the detail.

If you come from `@antelopejs/postgres` or `@antelopejs/mysql`, start with [the migration page](./migration.md).

## Pages for every engine

|                                           |                                                                                                                                                  |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Storage and schema](./storage.md)        | What a registered schema becomes in the database, the field-type table, and how registration converges                                           |
| [Indexes](./indexes.md)                   | How a declared index becomes an index of the database, the key columns behind it, and which queries reach it                                     |
| [Configuration](./configuration.md)       | Every option `construct` accepts, with its default on each engine, and [one database per instance](./configuration.md#one-database-per-instance) |
| [External mode](./external-mode.md)       | Reading and writing tables the module did not create, in a database it does not own                                                              |
| [Change feeds](./change-feeds.md)         | `changes()`, its ordering guarantee, its retention contract and its blind spots                                                                  |
| [Behaviour worth knowing](./behaviour.md) | Things that answer rather than throw, where the answer may surprise you                                                                          |
| [Batches](./batches.md)                   | Several queries that apply all or none, and what happens when two batches wait for each other                                                    |
| [Group callbacks](./group-callbacks.md)   | Nested queries and aggregates inside the callback of a `group`, and what MariaDB refuses                                                         |
| [Errors and refusals](./errors.md)        | Everything the module refuses, with the message it refuses by                                                                                    |
| [The connection probe](./probe.md)        | Checking a URL and what its account may do, outside the AntelopeJS runtime                                                                       |
| [Migration](./migration.md)               | Replacing either older package, and every behaviour that differs afterwards                                                                      |

## Pages for one engine

Each of these holds what only its engine does. MySQL has no page here, because the pages above describe it.

|                                                                    |                                                                                                                                |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| [PostgreSQL](./engines/postgresql.md)                              | The storage, the indexes and convergence, null fields, sorting, writes that contend, regular expressions and external mode     |
| [Change feeds on PostgreSQL](./engines/postgresql-change-feeds.md) | The order events arrive in, the unlogged log, and what a crash of the server does to a feed                                    |
| [MariaDB](./engines/mariadb.md)                                    | Running on MariaDB 11.8 and 12.3, and every place it behaves differently from MySQL                                            |
| [Queries on MariaDB](./engines/mariadb-queries.md)                 | Escaped and repeated keys, nested queries that read their outer row, and how fast MariaDB reads nested fields                  |
| [SQLite](./engines/sqlite.md)                                      | Running with no server: the URL, the files, the storage, writers in several processes, change feeds, external files and limits |
| [SQL Server](./engines/sqlserver.md)                               | The URL, the account, the storage, the indexes, regular expressions, change feeds, external mode and limits                    |

To choose between the engines, read [Where the engines differ](./behaviour.md#where-the-engines-differ).
