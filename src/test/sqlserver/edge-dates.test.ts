import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

const schema = new Schema<{ items: { _id: string; at: Date } }>("edge_dates", {
  items: { fields: { at: "date" }, indexes: {} },
});

const LAST = "9999-12-31T23:59:59.999Z";
const FIRST = "0001-01-01T00:00:00.000Z";

describe("a date part in a zone, at the edge of what a datetime2 holds", function () {
  this.timeout(60_000);
  const items = schema.instance("one").table("items");

  before(async () => {
    await schema.createInstance("one").run();
    await items
      .insert([
        { _id: "first", at: new Date(FIRST) },
        { _id: "last", at: new Date(LAST) },
      ])
      .run();
  });

  after(() => schema.destroyInstance("one").run());

  it("answers null past the edge, and the part on this side of it", async () => {
    for (const [east, west] of [
      ["+02:00", "-05:00"],
      ["Asia/Tokyo", "America/New_York"],
    ]) {
      const rows = await items
        .orderBy("_id")
        .map((row) => ({
          east: row.key("at").year(east),
          west: row.key("at").year(west),
        }))
        .run();
      expect(rows, `${east} and ${west}`).to.deep.equal([
        { east: 1, west: null },
        { east: null, west: 9999 },
      ]);
    }
  });
});
