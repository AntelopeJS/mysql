import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import {
  CloseOneFeed,
  type FeedEnvironment,
  LIVE,
  ReadFeedEvents,
} from "../../implementations/database/feeds";
import { WaitForSchemaReady } from "../../implementations/database/schema";
import { NextReqId } from "../polled-feed";
import { Opened, Pause, QUIET_MS, SettlesWithin } from "../watch";
import { IsInMemory, OpenedByAnother } from "./file";

const SCHEMA_ID = "idle_feeds";
/** Far longer than another program's commit takes to reach a feed, and shorter than its fallback wait. */
const TOLD_WITHIN_MS = 2500;

interface Item {
  _id: string;
}

const schema = new Schema<{ watched: Item; other: Item }>(SCHEMA_ID, {
  watched: { fields: {}, indexes: {} },
  other: { fields: {}, indexes: {} },
});
const watched = () => schema.instance().table("watched");
const other = () => schema.instance().table("other");

describe("a change feed with nothing to deliver", function () {
  this.timeout(30_000);

  let reqId = 0;
  let polls = 0;

  const env: FeedEnvironment = {
    ...LIVE,
    read: (statement) => {
      polls += 1;
      return LIVE.read(statement);
    },
  };

  let next: Promise<unknown[]>;

  before(() => WaitForSchemaReady(SCHEMA_ID));

  beforeEach(async () => {
    reqId = NextReqId();
    next = ReadFeedEvents(reqId, watched().changes().build(), env);
    expect(await SettlesWithin(next, QUIET_MS)).to.equal(false);
    await other().delete().run();
    await Pause(QUIET_MS);
  });

  afterEach(() => CloseOneFeed(reqId));

  it("does not read the log while the file is quiet, nor for the writes of another table", async () => {
    polls = 0;
    await Pause(QUIET_MS);
    expect(polls, "polls of a quiet file").to.equal(0);
    const logged = await Opened(other(), "probe");
    await other().insert({ _id: "elsewhere" }).run();
    await Pause(QUIET_MS);
    await logged.return?.();
    expect(polls, "polls for another table's rows").to.equal(0);
    await watched().insert({ _id: "own" }).run();
    expect(await next).to.have.nested.property("[0].newValue._id", "own");
  });

  it("is told of a row another program commits", async function () {
    if (IsInMemory()) {
      this.skip();
    }
    const program = OpenedByAnother();
    try {
      program.exec(
        `INSERT INTO ${SCHEMA_ID}__watched (_id, _instance) VALUES ('foreign', '')`,
      );
      expect(await SettlesWithin(next, TOLD_WITHIN_MS)).to.equal(true);
      expect(await next).to.have.nested.property("[0].newValue._id", "foreign");
    } finally {
      program.close();
    }
  });
});
