import { expect } from "chai";
import { IsDuplicateKeyError } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetDialect } from "../connection";

interface Note {
  _id: string;
  text?: string | null;
  revision?: string;
  size?: number;
}

const schema = new Schema<{ notes: Note }>("end_spaces", {
  notes: {
    fields: { text: "string", revision: "string", size: "number" },
    indexes: {},
  },
});

const notes = schema.instance("one").table("notes");

describe("texts that differ only in the spaces they end with", function () {
  this.timeout(60_000);

  before(() => schema.createInstance("one").run());

  beforeEach(() => notes.delete().run());

  after(() => schema.destroyInstance("one").run());

  it("stores an update that only adds or trims them, and counts it", async () => {
    await notes.insert({ _id: "a", text: "Ann " }).run();
    expect(await notes.get("a").update({ text: "Ann" }).run()).to.equal(1);
    expect((await notes.get("a").run())?.text).to.equal("Ann");
    expect(await notes.get("a").update({ text: "Ann" }).run()).to.equal(0);
    expect(
      await notes.get("a").replace({ _id: "a", text: "Ann  " }).run(),
    ).to.equal(1);
    expect((await notes.get("a").run())?.text).to.equal("Ann  ");
    expect(
      await notes
        .get("a")
        .update((row) => ({ text: row.key("text").concat(" ") }))
        .run(),
    ).to.equal(1);
    expect((await notes.get("a").run())?.text).to.equal("Ann   ");
  });

  it("tells null from a text of none and from one of spaces only", async () => {
    await notes.insert({ _id: "a", text: "" }).run();
    for (const text of [" ", null, "  ", ""]) {
      expect(await notes.get("a").update({ text }).run()).to.equal(1);
      expect((await notes.get("a").run())?.text ?? null).to.equal(text);
    }
  });

  it("refuses an atomic mutation whose expected revision differs by them", async () => {
    await notes.insert({ _id: "a", revision: "r", text: "before" }).run();
    const mutate = (expectedRevision: string) =>
      notes
        .atomicMutation("a", {
          type: "update",
          revisionField: "revision",
          expectedRevision,
          nextRevision: "next",
          patch: { text: "after" },
        })
        .run();
    expect(await mutate("r ")).to.equal("not-applied");
    expect((await notes.get("a").run())?.text).to.equal("before");
    expect(await mutate("r")).to.equal("applied");
  });

  it("takes a text of spaces only for true, and an empty one for false", async () => {
    await notes
      .insert([
        { _id: "empty", text: "" },
        { _id: "null", text: null },
        { _id: "spaces", text: "  " },
        { _id: "word", text: "a" },
      ])
      .run();
    const kept = await notes
      .filter((row) => row.key("text").cast<boolean>())
      .orderBy("_id")
      .run();
    expect(kept.map((row) => row._id)).to.deep.equal(["spaces", "word"]);
  });

  it("refuses an upsert of two ids the engine takes for one key as a duplicate", async () => {
    await notes.insert({ _id: "a", text: "before" }).run();
    const write = notes.insert(
      [
        { _id: "a", text: "one" },
        { _id: "a ", text: "two" },
      ],
      { conflict: "update" },
    );
    if (GetDialect().names.ignoresEndSpaces) {
      const refusal: unknown = await write.run().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(IsDuplicateKeyError(refusal), String(refusal)).to.equal(true);
      expect((await notes.get("a").run())?.text).to.equal("before");
    } else {
      await write.run();
      expect(await notes.count().run()).to.equal(2);
    }
  });
});
