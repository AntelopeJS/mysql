# Documentation

Reference for `@antelopejs/sql`, the PostgreSQL, MySQL, MariaDB, SQLite and SQL Server backend of AntelopeJS. The [root README](../README.md) covers installing the module and running a first query. The pages below hold the detail.

If you come from `@antelopejs/postgres` or `@antelopejs/mysql`, start with [the migration page](./migration.md).

## Pages for every engine

|                                                      |                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [Storage and schema](./storage.md)                   | What a registered schema becomes in the database, the field-type table, and how registration converges       |
| [Indexes](./indexes.md)                              | How a declared index becomes an index of the database, the key columns behind it, and which queries reach it |
| [Configuration](./configuration.md)                  | Every option `construct` accepts, with its default on each engine                                            |
| [External mode](./external-mode.md)                  | Reading tables the module did not create, in a database it does not own                                      |
| [One database per instance](./instance-databases.md) | Making each schema instance a database of the server, in external mode                                       |
| [Change feeds](./change-feeds.md)                    | `changes()`, its ordering guarantee, its retention contract and its blind spots                              |
| [Behaviour worth knowing](./behaviour.md)            | Things that answer rather than throw, where the answer may surprise you                                      |
| [Group callbacks](./group-callbacks.md)              | Nested queries and aggregates inside the callback of a `group`, and what MariaDB refuses                     |
| [Errors and refusals](./errors.md)                   | Everything the module refuses, with the message it refuses by                                                |
| [The connection probe](./probe.md)                   | Checking a URL and what its account may do, outside the AntelopeJS runtime                                   |
| [Migration](./migration.md)                          | Replacing either older package, and every behaviour that differs afterwards                                  |

## Pages that cover only PostgreSQL

|                                                            |                                                                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Storage on PostgreSQL](./storage-postgres.md)             | One PostgreSQL schema per schema id, the indexes, and convergence in one transaction        |
| [Change feeds on PostgreSQL](./change-feeds-postgres.md)   | The order events arrive in, the unlogged log, and what a crash of the server does to a feed |
| [Behaviour on PostgreSQL](./behaviour-postgres.md)         | Null fields, sorting, writes that contend and regular expressions                           |
| [External mode on PostgreSQL](./external-mode-postgres.md) | The value types, the keys, the grants and the catalog                                       |

## The page that covers only SQLite

[SQLite](./sqlite.md) is about running with no server. It holds the URL, the files, the storage layout, writers in several processes, change feeds, external files and the limits.

## The page that covers only SQL Server

[SQL Server](./sqlserver.md) holds the versions, the URL, the account, the storage layout, the indexes, regular expressions, change feeds, external mode and the limits.

## Pages that cover only MariaDB

|                                                        |                                                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| [MariaDB](./mariadb.md)                                | Running on MariaDB 11.8 and 12.3, and every place it behaves differently from MySQL |
| [Repeated keys on MariaDB](./mariadb-repeated-keys.md) | What each read takes from an object that names one key twice, on MariaDB and MySQL  |
| [MariaDB performance](./mariadb-performance.md)        | How fast MariaDB reads nested fields beside MySQL and PostgreSQL, and why           |

To choose between the engines, read [Where the engines differ](./behaviour.md#where-the-engines-differ).
