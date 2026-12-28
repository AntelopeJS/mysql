import { expect } from "chai";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { param, sql } from "../../statement";
import type { HeldConnection } from "../../connection";
import { EnsureTriggers } from "../../implementations/database/change-log";
import { WaitForIndexes } from "../../implementations/database/schema";
import { RegisteredOrigin } from "../../implementations/database/selection";
import { RowsDropped } from "../plans";
import { PolledFeed, ReapEverything } from "../polled-feed";
import { Run, StoredTable } from "../tables";
import { BegunWithXid } from "./begun";

interface Order {
  _id: string;
  name: string;
}

interface Tables {
  orders: Order;
  audits: Order;
}

const SCHEMA_ID = "feed_instances";
const QUIET = "quiet";
const BUSY = "busy";
const BUSY_ROWS = 50;

/** Enough events that they fill many batches of the feed. */
const OWN_ROWS = 100;

const FIELDS = { fields: { name: "string" }, indexes: {} } as const;
const DEFINITION: SchemaDefinition = { orders: FIELDS, audits: FIELDS };

const schema = new Schema<Tables>(SCHEMA_ID, DEFINITION);
const orders = (instance: string) => schema.instance(instance).table("orders");
const audits = () => schema.instance(BUSY).table("audits");

function Rows(prefix: string, count: number): Order[] {
  return Array.from({ length: count }, (_, n) => ({
    _id: `${prefix}-${n}`,
    name: `${prefix}-${n}`,
  }));
}

function Added(...ids: string[]) {
  return ids.map((_id) => ({
    changeType: "added",
    newValue: { _id, _instance: QUIET, name: _id },
  }));
}

function InsertOrder(
  session: HeldConnection,
  instance: string,
  id: string,
): Promise<void> {
  return Run(
    sql`INSERT INTO ${StoredTable(SCHEMA_ID, "orders")} (_instance, _id, name) VALUES (${param(instance)}, ${param(id)}, ${param(id)})`,
    session,
  );
}

/** The rows the feed's latest poll reads and drops, with a scan of the whole log priced out. */
async function DroppedByLatestPoll(feed: PolledFeed): Promise<number> {
  const session = await BegunWithXid();
  try {
    await session.apply(sql`SET LOCAL enable_seqscan = off`);
    return await RowsDropped(feed.latestPoll, session);
  } finally {
    await session.rollback();
    session.release();
  }
}

describe("the change feed of a quiet instance", function () {
  this.timeout(60_000);

  let feed: PolledFeed;

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await schema.createInstance(QUIET).run();
    await schema.createInstance(BUSY).run();
  });

  beforeEach(async () => {
    await orders(QUIET).delete().run();
    await orders(BUSY).delete().run();
    await audits().delete().run();
    feed = await PolledFeed.open(orders(QUIET).changes().build());
  });

  afterEach(() => feed.close());

  after(async () => {
    await schema.destroyInstance(QUIET).run();
    await schema.destroyInstance(BUSY).run();
  });

  it("stops reading the rows another instance logged, and still delivers its own", async () => {
    await orders(BUSY).insert(Rows("busy", BUSY_ROWS)).run();
    await feed.settles();
    expect(await DroppedByLatestPoll(feed)).to.equal(0);
    await orders(QUIET).insert(Rows("own", 2)).run();
    expect(await feed.receives(2)).to.deep.equal(Added("own-0", "own-1"));
  });

  it("delivers every event of its own when they fill many batches", async () => {
    const rows = Rows("own", OWN_ROWS);
    await orders(QUIET).insert(rows).run();
    expect(await feed.receives(OWN_ROWS)).to.deep.equal(
      Added(...rows.map(({ _id }) => _id)),
    );
  });

  it("delivers past another instance's open transaction and its unsettled rows", async () => {
    const own = await BegunWithXid();
    const open = await BegunWithXid();
    try {
      await InsertOrder(open, BUSY, "uncommitted");
      await orders(BUSY).insert(Rows("busy", 1)).run();
      await InsertOrder(own, QUIET, "own");
      await own.commit();
      expect(await feed.receives(1)).to.deep.equal(Added("own"));
    } finally {
      await open.rollback();
      await own.rollback();
      own.release();
      open.release();
    }
  });

  it("never skips its own open transaction behind a later row of another instance", async () => {
    const other = await BegunWithXid();
    const own = await BegunWithXid();
    try {
      await InsertOrder(own, QUIET, "own");
      await InsertOrder(other, BUSY, "busy");
      await other.commit();
      expect(await feed.receives(0)).to.deep.equal([]);
      await own.commit();
      expect(await feed.receives(1)).to.deep.equal(Added("own"));
    } finally {
      await other.rollback();
      await own.rollback();
      other.release();
      own.release();
    }
  });

  it("outlives the retention of rows only another table logged", async () => {
    await EnsureTriggers(RegisteredOrigin(SCHEMA_ID, "audits").plan);
    await audits().insert(Rows("audit", 1)).run();
    await feed.settles();
    expect(await ReapEverything()).to.equal(true);
    await feed.settles();
    expect(feed.failure).to.equal(undefined);
    await orders(QUIET).insert(Rows("own", 1)).run();
    expect(await feed.receives(1)).to.deep.equal(Added("own-0"));
  });
});
