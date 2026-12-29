import { expect } from "chai";

import { AcquireConnection } from "../../connection";
import { sql } from "../../statement";
import { FeedWriters } from "../feed-writers";
import { PolledFeed, ReapEverything } from "../polled-feed";
import { Run, StoredTable } from "../tables";

const SCHEMA_ID = "sqlserver_feed_writers";

/** The server takes at most 2,100 parameters with one request. */
const MORE_THAN_A_REQUEST_BINDS = 2200;

const { orders, Changes, Writer, Added, Hooks } = FeedWriters(
  SCHEMA_ID,
  async () => {
    const session = await AcquireConnection();
    await session.begin("session");
    return session;
  },
);

describe("a change feed on SQL Server beside open transactions", function () {
  this.timeout(60_000);

  let feed: PolledFeed | undefined;

  Hooks(async () => {
    await feed?.close();
    feed = undefined;
  });

  it("holds a row back while a transaction that wrote before it is open, then delivers both in the order they were written", async () => {
    feed = await PolledFeed.open(Changes());
    const older = await Writer.begin();
    const newer = await Writer.begin();
    await older.insert("first");
    await newer.insert("second");
    await newer.end("commit");
    await feed.settles();
    expect(feed.delivered).to.deep.equal([]);
    await older.end("commit");
    expect(await feed.receives(2)).to.deep.equal([
      Added("first"),
      Added("second"),
    ]);
  });

  it("goes past a transaction that rolls back", async () => {
    feed = await PolledFeed.open(Changes());
    const older = await Writer.begin();
    const newer = await Writer.begin();
    await older.insert("undone");
    await newer.insert("kept");
    await newer.end("commit");
    await older.end("rollback");
    expect(await feed.receives(1)).to.deep.equal([Added("kept")]);
  });

  it("delivers a row that commits after the feed opened, and none that had committed before, though it was written later", async () => {
    const late = await Writer.begin();
    await late.insert("late");
    const prompt = await Writer.begin();
    await prompt.insert("before");
    await prompt.end("commit");
    feed = await PolledFeed.open(Changes());
    await late.end("commit");
    await orders().insert({ _id: "after", name: "after" }).run();
    expect(await feed.receives(2)).to.deep.equal([
      Added("late"),
      Added("after"),
    ]);
  });

  it("delivers a row that commits after the feed opened, however many had committed above it", async () => {
    const late = await Writer.begin();
    await late.insert("late");
    await orders()
      .insert(
        Array.from({ length: MORE_THAN_A_REQUEST_BINDS }, (_, index) => ({
          _id: `before-${index}`,
          name: "before",
        })),
      )
      .run();
    feed = await PolledFeed.open(Changes());
    await late.end("commit");
    expect(await feed.receives(1)).to.deep.equal([Added("late")]);
  });

  it("outlives the reaping of the rows it has read, while another transaction is open", async () => {
    await orders().insert({ _id: "before", name: "before" }).run();
    const open = await Writer.begin();
    await open.insert("late");
    feed = await PolledFeed.open(Changes());
    expect(await ReapEverything()).to.equal(true);
    await feed.settles();
    await open.end("commit");
    expect(await feed.receives(1)).to.deep.equal([Added("late")]);
    expect(feed.failure).to.equal(undefined);
  });

  it("logs no event for a row a statement leaves as it was", async () => {
    feed = await PolledFeed.open(Changes());
    await orders().insert({ _id: "row", name: "row" }).run();
    await feed.receives(1);
    await Run(sql`UPDATE ${StoredTable(SCHEMA_ID, "orders")} SET name = name`);
    await orders().insert({ _id: "last", name: "last" }).run();
    expect(await feed.receives(2)).to.deep.equal([Added("row"), Added("last")]);
  });
});
