import { expect } from "chai";

import { CloseOneFeed } from "../../implementations/database/feeds";
import { FeedWriters } from "../feed-writers";
import { Pause } from "../watch";
import {
  BATCH_SIZE,
  NextReqId,
  PolledFeed,
  ReadEvents,
  ReapEverything,
} from "../polled-feed";
import { BegunWithXid } from "./begun";

const SCHEMA_ID = "feed_writers";

/** Long enough for a feed that polls every ten milliseconds to open and poll several times. */
const SEVERAL_POLLS_MS = 150;

const { orders, Changes, Writer, Stored, Added, Hooks } = FeedWriters(
  SCHEMA_ID,
  BegunWithXid,
);

function Names(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, n) => `${prefix}-${n}`);
}

describe("a change feed of an instance with concurrent writers", function () {
  this.timeout(60_000);

  let feed: PolledFeed | undefined;

  Hooks(async () => {
    await feed?.close();
    feed = undefined;
  });

  it("delivers a lower seq that commits after a higher one", async () => {
    feed = await PolledFeed.open(Changes());
    const older = await Writer.begin();
    const newer = await Writer.begin();
    await newer.insert("low-seq");
    await older.insert("high-seq");
    await older.end("commit");
    const first = await feed.receives(1);
    await newer.end("commit");
    const both = await feed.receives(2);
    expect(first).to.deep.equal([Added("high-seq")]);
    expect(both).to.deep.equal([Added("high-seq"), Added("low-seq")]);
  });

  it("delivers a lower seq that commits after the feed opened above it", async () => {
    const older = await Writer.begin();
    const newer = await Writer.begin();
    await newer.insert("low-seq");
    await older.insert("high-seq");
    await older.end("commit");
    feed = await PolledFeed.open(Changes());
    await newer.end("commit");
    expect(await feed.receives(1)).to.deep.equal([Added("low-seq")]);
  });

  it("delivers each event once when late ones fill several batches", async () => {
    const reqId = NextReqId();
    const first = ReadEvents(reqId, Changes());
    await Pause(SEVERAL_POLLS_MS);
    const older = await Writer.begin();
    const newer = await Writer.begin();
    const low = Names("low", 5);
    const high = Names("high", 5);
    await newer.insert(...low);
    await older.insert(...high);
    await older.end("commit");
    const delivered = [...(await first)];
    await newer.end("commit");
    while (delivered.length < low.length + high.length) {
      delivered.push(...(await ReadEvents(reqId, Changes())));
    }
    await CloseOneFeed(reqId);
    expect(delivered).to.deep.equal(
      [...high.slice(0, BATCH_SIZE), ...low, ...high.slice(BATCH_SIZE)].map(
        Added,
      ),
    );
  });

  it("keeps the order of one row while another writer stays open", async () => {
    feed = await PolledFeed.open(Changes());
    const older = await Writer.begin();
    const open = await Writer.begin();
    const newer = await Writer.begin();
    await newer.insert("order");
    await newer.end("commit");
    await older.rename("order", "renamed");
    await older.end("commit");
    const received = await feed.receives(2);
    await open.end("rollback");
    expect(received).to.deep.equal([
      Added("order"),
      {
        changeType: "modified",
        oldValue: Stored("order"),
        newValue: Stored("order", "renamed"),
      },
    ]);
  });

  it("outlives the retention of rows logged before it opened", async () => {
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

  it("ends when a late event was reaped before it read it", async () => {
    const reqId = NextReqId();
    const late = await Writer.begin();
    const prompt = await Writer.begin();
    await late.insert("late");
    await prompt.insert("prompt");
    await orders().insert({ _id: "before", name: "before" }).run();
    const first = ReadEvents(reqId, Changes());
    await Pause(SEVERAL_POLLS_MS);
    await prompt.end("commit");
    expect(await first).to.deep.equal([Added("prompt")]);
    await late.end("commit");
    expect(await ReapEverything()).to.equal(true);
    const failure: unknown = await ReadEvents(reqId, Changes()).catch(
      (err: unknown) => err,
    );
    expect(String(failure)).to.contain("were reaped before it read them");
  });
});
