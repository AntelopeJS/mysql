import { expect } from "chai";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { OnDriver } from "../../connection";
import type { Driver, StatementRunner } from "../../driver";
import {
  CloseOneFeed,
  type FeedEnvironment,
  LIVE,
  ReadFeedEvents,
} from "../../implementations/database/feeds";
import { WaitForIndexes } from "../../implementations/database/schema";
import { OpenElsewhere } from "../elsewhere";
import { NextReqId } from "../polled-feed";
import { WithOptions } from "../unit/spec-fixture";
import { Pause, QUIET_MS } from "../watch";

interface Order {
  _id: string;
  shelf: number;
}

const SCHEMA_ID = "feed_shared_cost";
const FEEDS = 40;
/** What the feeds may read with together: far fewer statements than one for each. */
const FEW = 10;

/** How often an idle feed reads the log here, a few times while the test waits. */
const IDLE_WAIT_MS = 100;
const TICK_MS = 5;

const DEFINITION: SchemaDefinition = {
  orders: { fields: { shelf: "number" }, indexes: {} },
};

const schema = new Schema<{ orders: Order }>(SCHEMA_ID, DEFINITION);
const orders = () => schema.instance().table("orders");

/** A driver whose every pooled read is counted. */
class CountedDriver {
  reads = 0;
  readonly driver: Driver;

  constructor(private readonly native: Driver) {
    const runner: StatementRunner = {
      read: async (statement) => {
        this.reads += 1;
        const connection = await native.acquire();
        try {
          return await connection.read(statement);
        } finally {
          connection.release();
        }
      },
      write: async (statement) => {
        const connection = await native.acquire();
        try {
          return await connection.write(statement);
        } finally {
          connection.release();
        }
      },
    };
    this.driver = {
      dialect: native.dialect,
      poolAdvice: native.poolAdvice,
      acquire: () => native.acquire(),
      idle: () => runner,
      listen: native.listen,
      end: () => native.end(),
    };
  }
}

describe("what the change feeds of one table read", function () {
  this.timeout(60_000);

  let counted: CountedDriver;
  let reqIds: number[] = [];
  let reads: Promise<unknown[]>[] = [];

  async function open(changePollIntervalMs: number): Promise<void> {
    let opened = 0;
    const env: FeedEnvironment = {
      ...LIVE,
      subscribe: async (table, wake) => {
        const stop = await LIVE.subscribe(table, wake);
        opened += 1;
        return stop;
      },
    };
    reqIds = Array.from({ length: FEEDS }, NextReqId);
    reads = await OnDriver(counted.driver, async () =>
      reqIds.map((reqId, shelf) => {
        const stages = orders()
          .filter((order) => order.key("shelf").eq(shelf))
          .changes()
          .build();
        return WithOptions({ changePollIntervalMs }, () =>
          ReadFeedEvents(reqId, stages, env),
        );
      }),
    );
    while (opened < FEEDS) {
      await Pause(TICK_MS);
    }
    await Pause(QUIET_MS);
    counted.reads = 0;
  }

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    counted = new CountedDriver(await OpenElsewhere());
  });

  afterEach(async () => {
    await Promise.all(reqIds.map(CloseOneFeed));
    await Promise.all(reads);
  });

  after(() => counted.driver.end());

  it("takes a few statements for a write, and not one for each feed", async () => {
    await open(60_000);
    await orders().insert({ _id: "one", shelf: 7 }).run();
    expect(await reads[7]).to.have.nested.property("[0].newValue._id", "one");
    await Pause(QUIET_MS);
    expect(counted.reads).to.be.within(1, FEW);
  });

  it("takes a statement each time the idle feeds are due, and not one for each feed", async () => {
    await open(IDLE_WAIT_MS);
    await Pause(QUIET_MS);
    expect(counted.reads).to.be.within(1, FEW);
  });
});
