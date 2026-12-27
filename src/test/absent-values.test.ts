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
});
