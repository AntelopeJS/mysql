import { expect } from "chai";
import type { StagedObject } from "@antelopejs/interface-database/common";
import { Schema } from "@antelopejs/interface-database/schema";

import { type Sql, param, sql } from "../statement";
import { AcquireConnection, Read } from "../connection";
import { WaitForIndexes } from "../implementations/database/schema";
import { BuiltObject, OnPostgres, OnSqlite, PerFamily } from "./native-sql";
import { PhysicalTable, Run, StoredTable } from "./tables";
import { Pause } from "./watch";

interface RecordValue {
  _id: string;
  revision?: string;
  value: string;
}

interface Tables {
  records: RecordValue;
  overflow: RecordValue;
}

const SCHEMA_ID = "atomic_contention";
const INSTANCE = "tenant";
const ID = "record";
const WAIT_DEADLINE_MS = 10_000;

/** Longer than InnoDB keeps the snapshot it answers `INNODB_TRX` from. */
const POLL_MS = 150;

const schema = new Schema<Tables>(SCHEMA_ID, {
  records: { fields: { revision: "string", value: "string" }, indexes: {} },
  overflow: { fields: { value: "string" }, indexes: {} },
});
const records = () => schema.instance(INSTANCE).table("records");
const overflow = () => schema.instance(INSTANCE).table("overflow");

/** The write the test makes first, by hand, on the one row of a table. */
function Winner(tableId: keyof Tables, set: Sql): Sql {
  return sql`UPDATE ${StoredTable(SCHEMA_ID, tableId)} SET ${set} WHERE _instance = ${param(INSTANCE)} AND _id = ${param(ID)}`;
}

/** Long enough for a write to take its place behind the transaction that is open, which no catalog of SQLite shows. */
const QUEUED_MS = 50;

/** Whether a write of the table waits for a lock another transaction holds. */
function Waits(tableId: keyof Tables): Sql {
  const pattern = `%${PhysicalTable(SCHEMA_ID, tableId)}%`;
  return PerFamily({
    mysql: sql`SELECT 1 FROM information_schema.INNODB_TRX WHERE trx_state = 'LOCK WAIT' AND trx_query LIKE ${param(pattern)}`,
    postgres: sql`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE ${param(pattern)}`,
    sqlite: sql`SELECT 1`,
    sqlserver: sql`SELECT 1 AS waits FROM sys.dm_exec_requests AS r CROSS APPLY sys.dm_exec_sql_text(r.sql_handle) AS t WHERE r.blocking_session_id <> 0 AND t.text LIKE ${param(pattern)}`,
  });
}

async function UntilWaiting(tableId: keyof Tables): Promise<void> {
  if (OnSqlite()) {
    await Pause(QUEUED_MS);
    return;
  }
  const deadline = Date.now() + WAIT_DEADLINE_MS;
  while ((await Read(Waits(tableId))).length === 0) {
    if (Date.now() > deadline) {
      throw new Error("the competing write never waited for the row's lock");
    }
    await Pause(POLL_MS);
  }
}

/** Answers what `query` does to a row `winner` changed in a transaction that commits while it waits. */
async function Compete<T>(
  tableId: keyof Tables,
  winner: Sql,
  query: StagedObject & { run(): Promise<T> },
): Promise<T> {
  const first = await AcquireConnection();
  try {
    await first.begin("session");
    await Run(winner, first);
    const pending = query.run();
    void pending.catch(() => {});
    await UntilWaiting(tableId);
    await first.commit();
    return await pending;
  } catch (err) {
    await first.rollback();
    throw err;
  } finally {
    first.release();
  }
}

const REVISED = sql`revision = 'next-a', value = 'writer-a'`;

const Stale = () => records().filter((row) => row.key("revision").eq("old"));

/**
 * What a filtered write answers for the row that stopped matching while the write waited for it.
 * PostgreSQL still writes it, as docs/behaviour.md says, and the other engines read it again first.
 */
const Unmatched = () => (OnPostgres() ? 1 : 0);

describe("writes that wait for a row another transaction changes", function () {
  this.timeout(60_000);

  before(() => WaitForIndexes(SCHEMA_ID));

  beforeEach(async () => {
    await records().delete().run();
    await records()
      .insert({ _id: ID, revision: "old", value: "initial" })
      .run();
  });

  it("updates a row that stopped matching its filter on PostgreSQL alone", async () => {
    const patch = Stale().update({ revision: "next-b", value: "writer-b" });
    expect(
      await Compete("records", Winner("records", REVISED), patch),
    ).to.equal(Unmatched());
    expect((await records().get(ID).run())?.value).to.equal(
      OnPostgres() ? "writer-b" : "writer-a",
    );
  });

  it("deletes a row that stopped matching its filter on PostgreSQL alone", async () => {
    const removal = Stale().delete();
    expect(
      await Compete("records", Winner("records", REVISED), removal),
    ).to.equal(Unmatched());
    expect(await records().count().run()).to.equal(1 - Unmatched());
  });

  it("applies one of two atomic patches of the same revision", async () => {
    const second = records().atomicMutation(ID, {
      type: "update",
      revisionField: "revision",
      expectedRevision: "old",
      nextRevision: "next-b",
      patch: { value: "writer-b" },
    });
    expect(
      await Compete("records", Winner("records", REVISED), second),
    ).to.equal("not-applied");
    expect(await records().get(ID).run()).to.include({
      revision: "next-a",
      value: "writer-a",
    });
  });

  it("does not atomically delete a row whose revision changed while it waited", async () => {
    const second = records().atomicMutation(ID, {
      type: "delete",
      revisionField: "revision",
      expectedRevision: "old",
    });
    expect(
      await Compete("records", Winner("records", REVISED), second),
    ).to.equal("not-applied");
    expect((await records().get(ID).run())?.value).to.equal("writer-a");
  });

  it("checks a scalar's equality again after the update it waited for", async () => {
    const second = records().atomicMutation(ID, {
      type: "deleteIfEqual",
      field: "value",
      expectedValue: "initial",
    });
    expect(
      await Compete("records", Winner("records", REVISED), second),
    ).to.equal("not-applied");
    expect((await records().get(ID).run())?.value).to.equal("writer-a");
  });

  it("bootstraps an undeclared revision once", async () => {
    await overflow().delete().run();
    await overflow().insert({ _id: ID, value: "initial" }).run();
    const second = overflow().atomicMutation(ID, {
      type: "update",
      revisionField: "revision",
      expectedRevision: { kind: "missing" },
      nextRevision: "next-b",
      patch: { value: "writer-b" },
    });
    const revision = BuiltObject({ revision: sql`'next-a'` });
    const first = Winner(
      "overflow",
      sql`_extra = ${revision}, value = 'writer-a'`,
    );
    expect(await Compete("overflow", first, second)).to.equal("not-applied");
    expect(await overflow().get(ID).run()).to.include({
      revision: "next-a",
      value: "writer-a",
    });
  });
});
