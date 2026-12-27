import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

const SCHEMA_ID = "missing_row_default";
const INSTANCE = "one";

interface Item {
  _id: string;
  name: string;
  count: number;
  soldAt: Date;
  detail: { color: string };
}

interface Owner {
  _id: string;
  itemId: string;
  at: number;
}

const schema = new Schema<{ items: Item; owners: Owner }>(SCHEMA_ID, {
  items: {
    fields: {
      name: "string",
      count: "number",
      soldAt: "date",
      detail: { color: "string" },
    },
    indexes: {},
  },
  owners: { fields: { itemId: "string", at: "number" }, indexes: {} },
});

const SOLD = new Date("2024-02-03T04:05:06.007Z");
const NEVER = new Date(0);

function Items() {
  return schema.instance(INSTANCE).table("items");
}

function Owners() {
  return schema.instance(INSTANCE).table("owners");
}

describe("a default over one row that may not be there", function () {
  this.timeout(60_000);

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Items()
      .insert([
        {
          _id: "a",
          name: "A",
          count: 1,
          soldAt: SOLD,
          detail: { color: "red" },
        },
        { _id: "b", name: "B" },
      ])
      .run();
    await Owners()
      .insert([
        { _id: "held", itemId: "a", at: 0 },
        { _id: "missing", itemId: "none", at: 9 },
      ])
      .run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("answers it for a missing row as for a missing field", async () => {
    const count = (id: string) =>
      Items().get(id).key("count").default(-1).run();
    expect(await count("a")).to.equal(1);
    expect(await count("b")).to.equal(-1);
    expect(await count("none")).to.equal(-1);
    expect(await Items().get("none").key("count", -2).run()).to.equal(-2);
    expect(await Items().get("none").default("no item").run()).to.equal(
      "no item",
    );
  });

  it("answers it for an nth past the last row", async () => {
    const named = Items().orderBy("name").key("name");
    expect(await named.nth(1).default("none").run()).to.equal("B");
    expect(await named.nth(9).default("none").run()).to.equal("none");
  });

  it("keeps the type of the value it stands for", async () => {
    const sold = (id: string) =>
      Items().get(id).key("soldAt").default(NEVER).run();
    expect(await sold("a")).to.deep.equal(SOLD);
    expect(await sold("none")).to.deep.equal(NEVER);
  });

  it("is read by the stages after it", async () => {
    const color = (id: string) =>
      Items()
        .get(id)
        .key("detail")
        .default({ color: "none" })
        .key("color")
        .run();
    expect(await color("a")).to.equal("red");
    expect(await color("none")).to.equal("none");
  });

  it("answers it in a query that reads the row outside it", async () => {
    const read = await Owners()
      .orderBy("_id")
      .map((owner) => ({
        count: Items().get(owner.key("itemId")).key("count").default(-1),
        color: Items()
          .get(owner.key("itemId"))
          .key("detail")
          .default({ color: "none" })
          .key("color"),
        name: Items()
          .orderBy("name")
          .key("name")
          .nth(owner.key("at"))
          .default("none"),
      }))
      .run();
    expect(read).to.deep.equal([
      { count: 1, color: "red", name: "A" },
      { count: -1, color: "none", name: "none" },
    ]);
  });

  it("still answers undefined for a missing row with no default", async () => {
    expect(await Items().get("none").run()).to.equal(undefined);
    expect(await Items().get("none").key("count").run()).to.equal(undefined);
    expect(await Items().orderBy("name").nth(9).run()).to.equal(null);
  });
});
