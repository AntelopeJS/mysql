import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { OnPostgres, OnSqlite } from "./native-sql";

const schema = new Schema<{ items: { _id: string; at: Date } }>("far_dates", {
  items: { fields: { at: "date" }, indexes: {} },
});

/** Years a text of four digits does not spell, the leap day of the year 0, and the last instant of `Date`. */
const DATES = [
  "-000043-03-15T12:30:00.000Z",
  "0000-02-29T00:00:00.000Z",
  "0099-12-31T23:59:59.999Z",
  "9999-12-31T23:59:59.999Z",
  "+010000-01-01T00:00:00.000Z",
  "+275760-09-13T00:00:00.000Z",
].map((text, index) => ({ _id: String(index), at: new Date(text) }));

const LATER = DATES.slice(3);

describe("a date far from today", function () {
  this.timeout(60_000);
  const items = schema.instance("one").table("items");

  before(async function () {
    if (!OnPostgres() && !OnSqlite()) {
      this.skip();
    }
    await schema.createInstance("one").run();
    await items.insert(DATES).run();
  });

  after(() => schema.destroyInstance("one").run());

  it("is the same date in a row, and in a document the query builds", async () => {
    const written = DATES.map(({ at }) => at.toISOString());
    const rows = await items.orderBy("_id").run();
    expect(rows.map(({ at }) => at.toISOString())).to.deep.equal(written);
    const kept = OnSqlite() ? DATES.slice(1) : DATES;
    const mapped = await items
      .orderBy("_id")
      .slice(DATES.length - kept.length)
      .map((row) => ({ at: row.key("at") }))
      .run();
    expect(mapped.map(({ at }) => at)).to.deep.equal(kept.map(({ at }) => at));
  });

  it("answers each part of itself", async () => {
    const parts = await items
      .orderBy("_id")
      .slice(DATES.length - LATER.length)
      .map((row) => ({
        year: row.key("at").year(),
        month: row.key("at").month(),
        day: row.key("at").day(),
        weekday: row.key("at").dayofweek(),
        hours: row.key("at").hours(),
        seconds: row.key("at").seconds(),
      }))
      .run();
    expect(parts).to.deep.equal(
      LATER.map(({ at }) => ({
        year: at.getUTCFullYear(),
        month: at.getUTCMonth() + 1,
        day: at.getUTCDate(),
        weekday: at.getUTCDay() || 7,
        hours: at.getUTCHours(),
        seconds: at.getUTCSeconds() + at.getUTCMilliseconds() / 1000,
      })),
    );
  });
});
