import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

interface Note {
  _id: string;
  text?: string;
  bag?: Record<string, number>;
  k?: number;
  "k "?: number;
}

const schema = new Schema<{ notes: Note }>("text_apart", {
  notes: { fields: { text: "string" }, indexes: {} },
});

const notes = schema.instance("one").table("notes");

const TEXTS = ["a", "a ", "a  ", "b", "a"];
const APART = ["a", "a ", "a  ", "b"];

describe("two texts that differ in the spaces they end with", function () {
  this.timeout(60_000);

  before(() => schema.createInstance("one").run());

  beforeEach(() => notes.delete().run());

  after(() => schema.destroyInstance("one").run());

  it("stay two in a dedup, a count and a group", async () => {
    await notes
      .insert(TEXTS.map((text, index) => ({ _id: String(index), text })))
      .run();
    const read = notes.map((row) => row.key("text"));
    expect(await notes.distinct("text").run()).to.have.members(APART);
    expect(await read.distinct().run()).to.have.members(APART);
    expect(await notes.distinct("text").count().run()).to.equal(4);
    expect(await notes.count("text").run()).to.equal(4);
    const groups = await notes
      .group("text", (stream, text) => ({ text, count: stream.count() }))
      .run();
    expect(groups).to.have.deep.members([
      { text: "a", count: 2 },
      { text: "a ", count: 1 },
      { text: "a  ", count: 1 },
      { text: "b", count: 1 },
    ]);
    const [group] = await notes
      .map((row) => ({ all: 1, text: row.key("text") }))
      .group("all", (stream) => ({
        field: stream.count("text"),
        kept: stream.distinct("text").count(),
      }))
      .run();
    expect(group).to.deep.equal({ field: 4, kept: 4 });
  });
});
