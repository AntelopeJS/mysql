---
title: Batches
description: How the AntelopeJS SQL module runs a batch of queries that apply all or none, what it does when batches wait for each other, and where it refuses one.
mode: reference
---

`instance.batch([q1, q2]).run()` runs its queries in order in one transaction at READ COMMITTED, so all of them apply or none. What a batch cannot do is part of [the interface's contract](https://interfaces.antelopejs.com/docs/database). This page is about what the module adds.

## When batches wait for each other

A deadlock or a lock-wait timeout rolls the batch back and runs it again from its first query, inserts and atomic mutations included. The limits are those of [a single write](./behaviour.md#writing).

Two batches that change the same rows in opposite orders wait for each other. On PostgreSQL, a batch held up for 250 ms gives way and runs again, one batch of a schema at a time. SQL Server looks for a deadlock only every five seconds, and can need more than one round: eight such batches took 7 to 12 seconds there. Write the rows in the same order in every batch to avoid the wait.

A batch holds one connection and its row locks until its last query ends. On SQLite, no other write runs meanwhile.

## Where a batch is refused

An external relation refuses it, before any query runs, with `A batch is not supported on {relation}, an external relation: run its queries one by one`.
