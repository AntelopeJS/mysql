import { expect } from "chai";
import { CROSS_INSTANCE, Schema } from "@antelopejs/interface-database/schema";

import { WaitForIndexes } from "../implementations/database/schema";
import { CompiledWrite } from "./compiled";
import { RowsReadByWrite } from "./plans";
import { Analyze } from "./tables";

interface Event {
  _id: string;
  at: Date;
}

const SCHEMA_ID = "range_delete";
const INSTANCE = "one";
const ROW_COUNT = 40_000;
const ROWS_PER_INSERT = 5000;
const PURGED = 1000;
/** A purge reads each of its rows a few times at most, and a scan of the table reads far more. */
const MOST_READ = PURGED * 8;
const SEED_TIMEOUT_MS = 120_000;
const START = Date.UTC(2026, 0, 1);

const schema = () =>
  new Schema<{ events: Event }>(SCHEMA_ID, {
    events: {
      fields: { at: "date" },
      indexes: { at: { crossInstance: true } },
    },
  });

let events: ReturnType<
  ReturnType<ReturnType<typeof schema>["instance"]>["table"]
>;

/** The events of the first `count` seconds. */
function Older(count: number) {
  const cutoff = new Date(START + count * 1000);
  return events.filter((row) => row.key("at").lt(cutoff));
}

async function Seed(): Promise<void> {
  const seeded = schema();
  await WaitForIndexes(SCHEMA_ID);
  await seeded.createInstance(INSTANCE).run();
  events = seeded.instance(INSTANCE).table("events");
  for (let at = 0; at < ROW_COUNT; at += ROWS_PER_INSERT) {
    await events
      .insert(
        Array.from({ length: ROWS_PER_INSERT }, (_, n) => ({
          _id: `event-${at + n}`,
          at: new Date(START + (at + n) * 1000),
        })),
      )
      .run();
  }
  await Analyze(SCHEMA_ID, "events");
}

describe("a delete over a time range", function () {
  this.timeout(SEED_TIMEOUT_MS);

  before(Seed);

  after(async () => {
    await schema().destroyInstance(INSTANCE).run();
  });

  it("reads none of the rows it keeps", async () => {
    const read = await RowsReadByWrite(
      CompiledWrite(Older(PURGED).delete()).statement,
    );
    expect(read).to.be.at.most(MOST_READ);
  });

  it("answers how many rows it removed, and removes no other", async () => {
    await Older(PURGED).delete().run();
    expect(
      await Older(2 * PURGED)
        .delete()
        .run(),
    ).to.equal(PURGED);
    expect(await events.count().run()).to.equal(ROW_COUNT - 2 * PURGED);
  });

  it("reads none of the rows it keeps, across instances", async () => {
    const cutoff = new Date(START + (ROW_COUNT - PURGED) * 1000);
    const newest = schema()
      .instance(CROSS_INSTANCE)
      .table("events")
      .filter((row) => row.key("at").ge(cutoff));
    const read = await RowsReadByWrite(
      CompiledWrite(newest.delete()).statement,
    );
    expect(read).to.be.at.most(MOST_READ);
  });
});
