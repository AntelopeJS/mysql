import { expect } from "chai";
import type { ValueProxy } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

type Stored = string | number | null | Stored[] | { [key: string]: Stored };

interface Reader {
  _id: string;
  a?: Stored;
  b?: Stored;
  size?: number;
  owner?: string;
  owners?: string[];
  list?: Stored[];
}

interface User {
  _id: string;
  email?: string;
  tags?: string[];
  alias?: Stored;
}

const schema = new Schema<{ readers: Reader; users: User }>("absent_values", {
  readers: {
    fields: { size: "number", owner: "string", owners: "string[]" },
    indexes: {},
  },
  users: { fields: { email: "string", tags: "string[]" }, indexes: {} },
});

const readers = schema.instance("one").table("readers");
const users = schema.instance("one").table("users");

async function Ids(
  condition: (row: ValueProxy<Reader>) => ValueProxy<boolean>,
): Promise<string[]> {
  const rows = await readers.filter(condition).orderBy("_id").run();
  return rows.map((row) => row._id);
}

describe("a value that is not there", function () {
  this.timeout(60_000);

  before(() => schema.createInstance("one").run());

  beforeEach(async () => {
    await readers.delete().run();
    await users.delete().run();
  });

  after(() => schema.destroyInstance("one").run());

  it("is neither above nor below another", async () => {
    await readers
      .insert([
        { _id: "both", a: 1, b: 2, size: 1 },
        { _id: "no a", b: 2, size: 1 },
        { _id: "no b", a: 1, size: 1 },
        { _id: "none" },
      ])
      .run();
    expect(await Ids((row) => row.key("a").lt(row.key("b")))).to.deep.equal([
      "both",
    ]);
    expect(await Ids((row) => row.key("a").le(row.key("b")))).to.deep.equal([
      "both",
    ]);
    expect(await Ids((row) => row.key("b").gt(row.key("a")))).to.deep.equal([
      "both",
    ]);
    expect(await Ids((row) => row.key("b").ge(row.key("a")))).to.deep.equal([
      "both",
    ]);
  });

  it("has no field, which is false and not unknown", async () => {
    await readers.insert([{ _id: "held", a: { x: 1 } }, { _id: "none" }]).run();
    const has = (row: ValueProxy<Reader>) => row.key("a").hasfields("x");
    expect(await readers.orderBy("_id").map(has).run()).to.deep.equal([
      true,
      false,
    ]);
    expect(await Ids(has)).to.deep.equal(["held"]);
    expect(await Ids((row) => has(row).eq(false))).to.deep.equal(["none"]);
    expect(await Ids((row) => has(row).not())).to.deep.equal(["none"]);
  });

  it("is no key a lookup finds another absent one by", async () => {
    await readers
      .insert([{ _id: "found", owner: "a", owners: ["a"] }, { _id: "none" }])
      .run();
    await users
      .insert([
        { _id: "u1", email: "a", tags: ["a"], alias: "a" },
        { _id: "u2" },
      ])
      .run();
    const byList = await readers
      .orderBy("_id")
      .lookup(users, "owners", "alias")
      .map((row) => ({ found: row.key("owners") }))
      .run();
    expect(
      byList.map(({ found }) => Array.isArray(found) && found.length),
    ).to.deep.equal([1, 0]);
    const byScalar = await readers
      .orderBy("_id")
      .lookup(users, "owner", "tags")
      .run();
    expect(byScalar.map((row) => row.owner?._id)).to.deep.equal([
      "u1",
      undefined,
    ]);
  });
});

describe("includes", function () {
  this.timeout(60_000);

  before(async () => {
    await schema.createInstance("one").run();
    await readers
      .insert([
        { _id: "list", list: [[1, 2]] },
        { _id: "null", list: [1, null] },
        { _id: "object", list: [{ a: 1, b: 2 }] },
      ])
      .run();
  });

  after(() => schema.destroyInstance("one").run());

  it("finds a whole element and no part of one", async () => {
    const holding = (value: Stored) =>
      Ids((row) => row.key("list").includes(value));
    expect(await holding({ a: 1 })).to.deep.equal([]);
    expect(await holding({ a: 1, b: 2 })).to.deep.equal(["object"]);
    expect(await holding([1])).to.deep.equal([]);
    expect(await holding([1, 2])).to.deep.equal(["list"]);
    expect(await holding(1)).to.deep.equal(["null"]);
  });

  it("finds a null", async () => {
    expect(await Ids((row) => row.key("list").includes(null))).to.deep.equal([
      "null",
    ]);
  });
});
