import { expect } from "chai";
import type { QueryStage } from "@antelopejs/interface-database/common";
import {
  CROSS_INSTANCE,
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import {
  CloseOneFeed,
  type FeedEnvironment,
  LIVE,
  ReadFeedEvents,
} from "../../implementations/database/feeds";
import { WaitForIndexes } from "../../implementations/database/schema";
import { NextReqId, PolledFeed } from "../polled-feed";
import { Pause } from "../watch";

interface Order {
  _id: string;
  shelf: number;
  name: string;
}

const SCHEMA_ID = "feed_shared";
const SHOPS = ["north", "south"];
const SHELVES = 6;

/** Enough feeds that a poll they share reads fewer events of each than a batch holds. */
const MANY_FEEDS = 40;
/** More events than one shared poll reads for one of so many feeds, and fewer than a batch holds. */
const BURST = 150;

const TICK_MS = 5;

const DEFINITION: SchemaDefinition = {
  orders: { fields: { shelf: "number", name: "string" }, indexes: {} },
};

const schema = new Schema<{ orders: Order }>(SCHEMA_ID, DEFINITION);
const orders = (shop: string) => schema.instance(shop).table("orders");

function Rows(shop: string, count: number): Order[] {
  return Array.from({ length: count }, (_, n) => ({
    _id: `${shop}-${n}`,
    shelf: n % SHELVES,
    name: `it's {"${n}"}`,
  }));
}

function Added(shop: string, rows: readonly Order[]) {
  return rows.map((row) => ({
    changeType: "added",
    newValue: { ...row, _instance: shop },
  }));
}

/** Opens a feed over each of `queries`, then answers what `write` has each deliver, as read by `reqId`s of its own. */
async function DeliveredTo(
  queries: readonly QueryStage[][],
  count: number,
  write: () => Promise<void>,
): Promise<unknown[][]> {
  let opened = 0;
  const env: FeedEnvironment = {
    ...LIVE,
    subscribe: async (table, wake) => {
      const stop = await LIVE.subscribe(table, wake);
      opened += 1;
      return stop;
    },
  };
  const feeds = queries.map((stages) => ({ stages, reqId: NextReqId() }));
  const reading = feeds.map(async ({ stages, reqId }) => {
    const delivered: unknown[] = [];
    while (delivered.length < count) {
      const events = await ReadFeedEvents(reqId, stages, env);
      delivered.push(...events);
    }
    return delivered;
  });
  try {
    while (opened < feeds.length) {
      await Pause(TICK_MS);
    }
    await write();
    return await Promise.all(reading);
  } finally {
    await Promise.all(feeds.map(({ reqId }) => CloseOneFeed(reqId)));
  }
}

describe("many change feeds open on one table", function () {
  this.timeout(60_000);

  let feeds: PolledFeed[] = [];

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    for (const shop of SHOPS) {
      await schema.createInstance(shop).run();
    }
  });

  beforeEach(async () => {
    for (const shop of SHOPS) {
      await orders(shop).delete().run();
    }
  });

  afterEach(async () => {
    await Promise.all(feeds.map((feed) => feed.close()));
    feeds = [];
  });

  after(async () => {
    for (const shop of SHOPS) {
      await schema.destroyInstance(shop).run();
    }
  });

  it("deliver each its own instance's and filter's events, in order", async () => {
    const watched = SHOPS.flatMap((shop) =>
      Array.from({ length: SHELVES }, (_, shelf) => ({ shop, shelf })),
    );
    feeds = await Promise.all(
      watched.map(({ shop, shelf }) =>
        PolledFeed.open(
          orders(shop)
            .filter((order) => order.key("shelf").eq(shelf))
            .changes()
            .build(),
        ),
      ),
    );
    const everything = await PolledFeed.open(
      schema.instance(CROSS_INSTANCE).table("orders").changes().build(),
    );
    feeds.push(everything);
    for (const shop of SHOPS) {
      await orders(shop).insert(Rows(shop, 30)).run();
    }
    const all = SHOPS.map((shop) => ({ shop, rows: Rows(shop, 30) }));
    for (const [index, { shop, shelf }] of watched.entries()) {
      const own = Rows(shop, 30).filter((row) => row.shelf === shelf);
      expect(await feeds[index].receives(own.length)).to.deep.equal(
        Added(shop, own),
      );
    }
    expect(await everything.receives(60)).to.deep.equal(
      all.flatMap(({ shop, rows }) => Added(shop, rows)),
    );
  });

  it("deliver a write of more events than a shared poll reads for each, whole and in order", async () => {
    const [shop] = SHOPS;
    const rows = Rows(shop, BURST);
    const queries = Array.from({ length: MANY_FEEDS }, (_, above) =>
      orders(shop)
        .filter((order) => order.key("shelf").gt(-1 - above))
        .changes()
        .build(),
    );
    const delivered = await DeliveredTo(queries, BURST, async () => {
      await orders(shop).insert(rows).run();
    });
    for (const events of delivered) {
      expect(events).to.deep.equal(Added(shop, rows));
    }
  });

  it("deliver beside one whose every poll the server refuses", async () => {
    const [shop] = SHOPS;
    const named = (name: string) =>
      orders(shop)
        .filter((order) => order.key("name").eq(name))
        .changes()
        .build();
    const refused = NextReqId();
    const never = ReadFeedEvents(refused, named("\0"));
    feeds = await Promise.all(
      ["a", "b", "c"].map((name) => PolledFeed.open(named(name))),
    );
    const rows = ["a", "b", "c"].map((name) => ({ _id: name, shelf: 0, name }));
    await orders(shop).insert(rows).run();
    for (const [index, feed] of feeds.entries()) {
      expect(await feed.receives(1)).to.deep.equal(Added(shop, [rows[index]]));
    }
    await CloseOneFeed(refused);
    expect(await never).to.deep.equal([]);
  });
});
