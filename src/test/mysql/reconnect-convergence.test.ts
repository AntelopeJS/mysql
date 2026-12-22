import { expect } from "chai";
import { type Connection, createConnection } from "mysql2/promise";
import { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../../statement";
import { Bind } from "../bind";
import { GetOptions } from "../../config";
import { Read } from "../../connection";
import { Schemas } from "../../implementations/database/schema";
import { Reconnect, StoredTable } from "../tables";
import { Pause } from "../watch";

interface Item {
  _id: string;
  label: string;
}

const SCHEMA_ID = "reconnect-stale";

const DEFINITION = { items: { fields: { label: "string" }, indexes: {} } };

const WIDER = {
  items: { fields: { label: "string", note: "string" }, indexes: {} },
};

/** Longer than a tables phase takes to reach an ALTER that waits on a lock, and to give up on it. */
const WAITING_DEADLINE_MS = 15_000;

/** Far shorter than the pause a tables phase takes after a lock timeout before it tries again. */
const POLL_MS = 5;

const WRITTEN: Item = { _id: "one", label: "after" };

/** Holds a metadata lock on the schema's table, from an open transaction outside the pool. */
async function HoldTableLock(schemaId: string): Promise<Connection> {
  const holder = await createConnection(GetOptions().url);
  await holder.query("START TRANSACTION");
  await holder.query(Bind(sql`SELECT * FROM ${StoredTable(schemaId)}`).sql);
  return holder;
}

async function AlterWaitingOnLock(): Promise<boolean> {
  const rows = await Read(
    sql`SELECT 1 AS waiting FROM information_schema.PROCESSLIST WHERE STATE = 'Waiting for table metadata lock' AND INFO LIKE 'ALTER TABLE%'`,
  );
  return rows.length > 0;
}

/** Polls until an ALTER is, or is no longer, waiting on a metadata lock. */
async function UntilAlterWaiting(waiting: boolean, what: string) {
  const deadline = Date.now() + WAITING_DEADLINE_MS;
  while ((await AlterWaitingOnLock()) !== waiting) {
    if (Date.now() > deadline) {
      expect.fail(what);
    }
    await Pause(POLL_MS);
  }
}

describe("a tables phase that pauses between two attempts at a lock when the adapter reconnects", function () {
  this.timeout(60_000);

  after(() => {
    Schemas.unregister(SCHEMA_ID);
  });

  it("serves the first call after the reconnect that ended its pool", async () => {
    const schema = new Schema<{ items: Item }>(SCHEMA_ID, DEFINITION);
    await schema.instance().table("items").insert(WRITTEN).run();
    const holder = await HoldTableLock(SCHEMA_ID);
    const wider = new Schema<{ items: Item }>(SCHEMA_ID, WIDER);
    try {
      await UntilAlterWaiting(
        true,
        "the tables phase runs an ALTER that waits on the lock",
      );
      await UntilAlterWaiting(false, "the ALTER gives up on the lock");
      await Reconnect(GetOptions());
    } finally {
      await holder.end();
    }
    expect(
      await wider.instance().table("items").get(WRITTEN._id).run(),
    ).to.deep.equal(WRITTEN);
  });
});
