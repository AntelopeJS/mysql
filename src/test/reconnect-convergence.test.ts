import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions } from "../config";
import { AcquireConnection, GetDialect } from "../connection";
import { LockName } from "../implementations/database/locks";
import { Schemas } from "../implementations/database/schema";
import { SchemaKey } from "../implementations/database/registry";
import { OpenElsewhere } from "./elsewhere";
import { PoolOf } from "./native-sql";
import { Reconnect } from "./tables";
import { Pause } from "./watch";

interface Item {
  _id: string;
  label: string;
}

const DEFINITION = { items: { fields: { label: "string" }, indexes: {} } };

/** Far longer than a reconnect takes, and shorter than the test holds the tables lock. */
const RECONNECT_MS = 3000;

/** Longer than a disconnect takes to end the pool. */
const RECONNECT_BEGINS_MS = 100;

const WRITTEN: Item = { _id: "one", label: "after" };

/** What became of a query that waited for a connection, once a reconnect had time to settle it. */
function Outcome(query: Promise<unknown>): Promise<string> {
  return Promise.race([
    query.then(() => "answered", String),
    Pause(RECONNECT_MS).then(() => "still waiting"),
  ]);
}

/** Writes {@link WRITTEN} through the schema and answers what reading it back finds. */
async function WrittenAndRead(schema: Schema<{ items: Item }>) {
  const items = schema.instance().table("items");
  await items.insert(WRITTEN).run();
  return items.get(WRITTEN._id).run();
}

/** Takes the schema's tables lock as another process does, and answers how to let it go. */
async function HoldTablesLock(schemaId: string): Promise<() => Promise<void>> {
  const elsewhere = await OpenElsewhere();
  const dialect = GetDialect();
  const holder = await elsewhere.acquire();
  const name = await LockName(holder, dialect, "tables", SchemaKey(schemaId));
  const { transactional } = dialect.ddl;
  if (transactional) {
    await holder.begin("session");
  }
  await holder.read(
    transactional
      ? transactional.lock(name)
      : dialect.session.acquireLock(name),
  );
  return () => {
    holder.destroy();
    return elsewhere.end();
  };
}

describe("a schema whose registration is still converging when the adapter reconnects", function () {
  this.timeout(60_000);

  const ids = [
    "reconnect-converging",
    "reconnect-queued",
    "reconnect-ready",
    "reconnect-unconnected",
  ];

  after(() => {
    for (const id of ids) {
      Schemas.unregister(id);
    }
  });

  it("converges, and serves writes and reads once reconnected", async () => {
    const schema = new Schema<{ items: Item }>(ids[0], DEFINITION);
    await Reconnect(GetOptions());
    expect(await WrittenAndRead(schema)).to.deep.equal(WRITTEN);
  });

  it("lets the adapter reconnect while another process holds its tables lock, and converges once that process is done", async () => {
    const release = await HoldTablesLock(ids[1]);
    const schema = new Schema<{ items: Item }>(ids[1], DEFINITION);
    const reconnecting = Reconnect(GetOptions());
    try {
      const outcome = await Promise.race([
        reconnecting.then(() => "reconnected"),
        Pause(RECONNECT_MS).then(() => "still disconnecting"),
      ]);
      expect(outcome).to.equal("reconnected");
    } finally {
      await release();
      await reconnecting;
    }
    expect(await WrittenAndRead(schema)).to.deep.equal(WRITTEN);
  });

  it("tells whoever waits for a connection why it got none, and converges on the next pool", async () => {
    const options = GetOptions();
    const ready = new Schema<{ items: Item }>(ids[2], DEFINITION);
    await ready.instance().table("items").delete().run();
    await Reconnect({ ...options, pool: PoolOf(1) });
    await ready.instance().table("items").count().run();
    const held = await AcquireConnection();
    const schema = new Schema<{ items: Item }>(ids[3], DEFINITION);
    const outcomes = Promise.all([
      Outcome(schema.instance().table("items").count().run()),
      Outcome(ready.instance().table("items").insert(WRITTEN).run()),
    ]);
    const reconnecting = Reconnect(options);
    await Pause(RECONNECT_BEGINS_MS);
    held.release();
    await reconnecting;
    for (const outcome of await outcomes) {
      expect(outcome).to.match(
        /^answered$|pool (ended|is closed)|adapter is not connected/i,
      );
    }
    expect(await WrittenAndRead(schema)).to.deep.equal(WRITTEN);
  });
});
