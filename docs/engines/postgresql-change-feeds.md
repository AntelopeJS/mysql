---
title: Change feeds on PostgreSQL
description: How change feeds work on PostgreSQL, from statement triggers and an unlogged log to notifications, and what order, retention and crash recovery mean for a feed.
mode: explanation
---

On PostgreSQL, a change feed is statement triggers that fill one unlogged log, a notification that says a table changed, and a pull-based reader. This page covers what that design does that the one on MySQL and MariaDB does not. [Change feeds](../change-feeds.md) covers the interface, filtered feeds and what a feed cannot see on any engine.

## Capture

The first feed on a table installs three triggers on it, `antelopejs_changes_insert`, `antelopejs_changes_update` and `antelopejs_changes_delete`. Each runs once per statement, over all the rows the statement wrote, and logs them into `__antelope.changes` in the writer's own transaction. A log row holds the table's whole row before the write, after it, or both. Each process puts the triggers in place the first time it opens a feed on the table. That step waits for the transactions that are writing to the table, and later writes wait behind it.

A table with these triggers is watched, and stays watched: the module never removes them. From then on, every write to the table costs a log row per changed row, whoever the writer is.

The triggers log whole rows, whatever the columns are, so a column that registration adds or drops needs no new trigger. An open feed follows a new registration in its process: it reads a field declared since then from its column. It also means that a write which leaves a row as it was is logged, when SQL made it. The feed then delivers a `modified` event whose two sides are equal. The module's own `update` and `replace` leave out the rows they would not change, except an `update(fn)` whose document is not known until the statement runs. The backfill that moves a newly declared field out of `_extra` is such a write, so a watched table delivers one such event per row it moves.

A document in an event leaves out a declared field with no value, where a read of the whole table row answers `null`. A JSON null in a declared JSON column reads as no value too.

## What the account needs

The account that registers the schema owns the table, the log and the functions, so it needs nothing more to open a feed. PostgreSQL has no counterpart to the `SUPER` rule of MySQL.

The trigger functions run with the rights of whoever writes. If another role writes to a watched table, grant it what the log needs, or its writes fail:

```sql
GRANT USAGE ON SCHEMA __antelope TO other_writer;
GRANT INSERT ON __antelope.changes TO other_writer;
GRANT USAGE ON SEQUENCE __antelope.changes_seq_seq TO other_writer;
```

## Ordering

Per-row order is guaranteed. Two writers to the same row serialize on its lock, so their events arrive in commit order.

Each read of the log delivers every event committed since the previous read, in the order the events were written. So when a transaction writes first but commits last, its events arrive after those of the transaction that committed before it. A full batch stops early, and the next read continues with what is left. The events of a large transaction can therefore arrive in several batches.

A batch `insert` with a conflict mode writes its documents in the order of their `_id`, so its events follow that order and not the order of the documents. The rows it added and the rows it changed are logged by two triggers, so each kind arrives together. Under `conflict: "update"`, documents that name different fields are written in separate groups, each in the order of `_id`.

An open transaction delays only its own events. While a writing transaction stays open anywhere in the database, each read scans again the events that the table logged since that transaction began, so reads get slower the longer it lasts. A read-only transaction has no such cost.

## Delivery

A feed delivers exactly the events committed after it opened. That includes the events of a transaction that was already open at that moment, whenever it wrote them. An event committed before the feed opened is not delivered.

Each commit that logged rows announces its tables with `NOTIFY` on the channel `antelopejs_changes`. A process that has opened a feed keeps one connection that listens there, and wakes the feeds of the announced tables. That connection is outside the pool, and it opens with the same `url` and `pool` options, TLS included. It needs a session of its own on the server, so where they lead to a connection pooler in transaction mode, feeds wait for `changePollIntervalMs` instead.

Feeds that read the log at the same moment share one statement, up to 50 feeds each. That is the case for the feeds that one write woke, and for the feeds with nothing to deliver, which wait out `changePollIntervalMs` together. Feeds share when the server gets the same SQL for them apart from the values: the same stages over the same fields, with other constants, another instance or both. Each feed receives exactly the rows that a statement of its own would read at that moment. While more than ten feeds are open, a shared statement reads fewer than `changeBatchSize` events for each, 51 from 50 feeds on. A feed that has more to read goes on at once.

These feeds read with a statement of their own:

- A feed whose stages read another table, such as a `lookup`, and a feed that reads on after more than five full batches in a row, which it then reads at `changeBatchSize`. Others would have to wait for them.
- For a minute, a feed whose read the server refused, or that took more than its part of a shared statement that ran longer than 100 ms.

When a shared statement fails, each of its feeds reads again alone at once, so only a feed whose own read fails logs a failure and waits. If that happens twice in a row and no feed's own read fails, they all read alone for a minute.

When the listening connection fails, the module logs a warning and opens it again after 50 ms, doubled up to 5 s. No event is lost meanwhile: every feed also reads the log each `changePollIntervalMs`, 5 s by default, without being woken.

## Retention

Retention is a contract, as on every engine. The module deletes events older than `changeRetentionMs`, five minutes by default. Every owned instance has a timer for this that fires twice per window, and one process at a time does the work, under an advisory lock. A deployment that is entirely down leaves the log to grow with whatever else still writes to watched tables.

An event's age counts from the start of the transaction that wrote it. So a writing transaction that stays open longer than `changeRetentionMs` can end a feed, because its events are past their age as soon as it commits.

The module keeps one high-water for the whole log: the highest `seq` it deleted, whatever the table. A consumer that asks for its next event keeps its feed ahead of that number, also when its own table is quiet. A consumer that stalls for longer than the window can see its feed end because the events of another table went.

## When the log is emptied

The log is an unlogged table, which makes writes to it cheaper and means that it does not survive the server. That is safe because no feed ever replays what came before it opened. It does decide when a feed ends:

- **The server restarts.** Every open feed ends with an error at its next read.
- **The server recovers from a crash.** When a backend dies, for example killed by the operating system for lack of memory, PostgreSQL ends every session, recovers, and empties unlogged tables. Its start time stays the same. The module notices because the log holds a birth row under `seq` 0 with a random marker, which goes with the rest. An open feed ends with an error at its next read.
- **Someone empties the log**, such as with `TRUNCATE`. The birth row goes too, and open feeds end the same way.

A feed opened afterwards writes a new birth row and delivers from there. [Errors and refusals](../errors.md#change-feeds) lists each message.

A document nested too deep never ends a feed here. PostgreSQL has no limit of 100 levels.
