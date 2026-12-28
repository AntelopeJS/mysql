import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { ident, param, sql } from "../../statement";
import { Run, StoredTable } from "../tables";

const SCHEMA_ID = "out_of_range";
const INSTANCE = "one";

/** Its two numbers are written past the module, `text` as a text and `size` in a document. */
interface Item {
  _id: string;
  text?: number;
  spec?: { size: number };
}

/** Numbers past what a double holds, at both ends of its range. */
const OUTSIDE = ["1e400", "-1e400", "1e-400", "2e-324"];
/** The largest and the smallest double, and one of each sign between. */
const INSIDE = [
  "1.7976931348623157e308",
  "-1.7976931348623157e308",
  "5e-324",
  "-7",
  "0",
];

/** What each number reads as, by its text. */
const READ = new Map([
  ...OUTSIDE.map((text) => [text, null] as const),
  ...INSIDE.map((text) => [text, Number(text)] as const),
]);

const schema = new Schema<{ items: Item }>(SCHEMA_ID, {
  items: {
    fields: { text: "string", spec: { size: "number" } },
    indexes: {},
  },
});

describe("a stored number no double holds", function () {
  this.timeout(30_000);
  const items = schema.instance(INSTANCE).table("items");

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await items.insert([...READ.keys()].map((_id) => ({ _id }))).run();
    await Run(
      sql`UPDATE ${StoredTable(SCHEMA_ID)} SET ${ident("text")} = _id, ${ident("spec")} = jsonb_build_object('size', _id::numeric) WHERE ${ident("_instance")} = ${param(INSTANCE)}`,
    );
  });

  after(() => schema.destroyInstance(INSTANCE).run());

  it("reads as null out of a text, and every other text as its number", async () => {
    const read = await items
      .map((row) => ({ _id: row.key("_id"), value: row.key("text").mul(1) }))
      .run();
    expect(new Map(read.map(({ _id, value }) => [_id, value]))).to.deep.equal(
      READ,
    );
  });

  it("reads as null out of a document, and every other number as itself", async () => {
    const read = await items
      .map((row) => ({
        _id: row.key("_id"),
        value: row.key("spec").key("size").mul(1),
      }))
      .run();
    expect(new Map(read.map(({ _id, value }) => [_id, value]))).to.deep.equal(
      READ,
    );
  });

  it("leaves a filter on the field to answer the other rows", async () => {
    const above = await items
      .filter((row) => row.key("spec").key("size").gt(-8))
      .run();
    expect(above.map(({ _id }) => _id)).to.have.members([
      "1.7976931348623157e308",
      "5e-324",
      "-7",
      "0",
    ]);
  });
});
