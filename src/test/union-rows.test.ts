import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

const SCHEMA_ID = "union_rows";

/** An entry of one table: `at`, `tags` and `about` are declared, `mood` is not. */
interface Entry {
  _id: string;
  rank?: number;
  at?: Date;
  tags?: string[];
  about?: { note: string };
  mood?: string | null;
}

const schema = new Schema<{ entries: Entry; others: Entry }>(SCHEMA_ID, {
  entries: {
    fields: { rank: "number", at: "date", tags: "string[]", about: "object" },
    indexes: { rank: {} },
  },
  others: { fields: { rank: "string" }, indexes: {} },
});

const FIRST: Entry[] = [
  {
    _id: "a",
    rank: 3,
    at: new Date("2026-01-03T00:00:00.123Z"),
    tags: ["x", "y"],
    about: { note: "n" },
    mood: "good",
  },
  { _id: "b", rank: 1, mood: null },
];

const SECOND: Entry[] = [
  { _id: "a", rank: 2, at: new Date("2026-01-01T00:00:00Z"), mood: "good" },
  { _id: "c" },
];

function Entries(instance: string) {
  return schema.instance(instance).table("entries");
}

function Both() {
  return Entries("one").union(Entries("two"));
}

describe("a union of the rows of one table", () => {
  before(async () => {
    await schema.createInstance("one").run();
    await schema.createInstance("two").run();
    await Entries("one").insert(FIRST).run();
    await Entries("two").insert(SECOND).run();
    await schema.instance("one").table("others").insert({ _id: "o" }).run();
  });

  after(async () => {
    await schema.destroyInstance("one").run();
    await schema.destroyInstance("two").run();
  });

  it("answers each row of either side as that side alone answers it", async () => {
    const alone = [
      ...(await Entries("one").run()),
      ...(await Entries("two").run()),
    ];
    expect(alone).to.have.length(4);
    expect(await Both().run()).to.have.deep.members(alone);
  });

  it("reads declared and undeclared members of both sides in what follows it", async () => {
    const good = Both().filter((entry) => entry.key("mood").eq("good"));
    expect(await good.count().run()).to.equal(2);
    expect(
      await Both()
        .orderBy("at")
        .filter((entry) => entry.key("rank").ge(2))
        .map((entry) => entry.key("rank"))
        .run(),
    ).to.deep.equal([2, 3]);
    expect(
      await Both()
        .group("_id", (rows, id) => ({ id, rows: rows.count() }))
        .orderBy("id")
        .run(),
    ).to.deep.equal([
      { id: "a", rows: 2 },
      { id: "b", rows: 1 },
      { id: "c", rows: 1 },
    ]);
  });

  it("counts every row of both sides, whatever unions and sorts them", async () => {
    expect(await Both().count().run()).to.equal(4);
    expect(await Both().orderBy("rank").count().run()).to.equal(4);
    expect(await Both().union(Entries("one")).count().run()).to.equal(6);
    expect(await Entries("one").union(Both()).count().run()).to.equal(6);
    expect(await Both().count("rank").run()).to.equal(3);
  });

  it("keeps the rows each side's own order and bounds choose", async () => {
    const ends = Entries("one")
      .orderBy("rank", "desc")
      .slice(0, 1)
      .union(Entries("one").orderBy("rank").slice(0, 1));
    const ids = (await ends.run()).map(({ _id }) => _id);
    expect(ids.toSorted()).to.deep.equal(["a", "b"]);
  });

  it("keeps the members of each side's own table where the tables differ", async () => {
    const mixed = Entries("two").union(schema.instance("one").table("others"));
    const ids = (await mixed.run()).map(({ _id }) => _id);
    expect(ids.toSorted()).to.deep.equal(["a", "c", "o"]);
  });
});
