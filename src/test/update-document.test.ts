import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { AsRead } from "./tables";

interface Document {
  _id: string;
  stage?: string;
  args?: unknown[];
  nested?: { gone?: string; kept?: number };
}

interface Tables {
  records: Document;
}

const schema = new Schema<Tables>("update_document", {
  records: { fields: { stage: "string" }, indexes: {} },
});
const table = schema.instance("tenant").table("records");
const ID = "one";

describe("update given a document shaped like a recorded lambda", function () {
  this.timeout(30_000);

  beforeEach(async () => {
    await table.delete().run();
  });

  it("writes a document holding stage func and an args pair as a document", async () => {
    await table.insert({ _id: ID, stage: "before" }).run();
    await table
      .get(ID)
      .update({ stage: "func", args: [[1, 2], "x"] })
      .run();
    expect(await table.get(ID).run()).to.deep.include({
      stage: "func",
      args: [[1, 2], "x"],
    });
  });
});

describe("update given a function that returns a list", function () {
  this.timeout(30_000);

  it("leaves the row as it is, even when an item is the name of a field", async () => {
    await table.delete().run();
    await table.insert({ _id: ID, stage: "before", args: ["stage"] }).run();
    await table
      .get(ID)
      .update((row) => row.key("args").cast<Pick<Document, "stage">>())
      .run();
    expect(await table.get(ID).run()).to.deep.include({
      stage: "before",
      args: ["stage"],
    });
  });
});

/** A row as MongoDB stores it, a field set to `undefined` being null. */
interface Merged {
  _id: string;
  stage: string | null;
  args: null;
  nested: { gone: null; kept: number };
}

/** Inserts over `conflict: "update"` and answers the row left. */
async function Upserted(document: Parameters<typeof table.insert>[0]) {
  const [id] = await table.insert(document, { conflict: "update" }).run();
  return table.get(id).run();
}

describe("an insert with conflict update given a field set to undefined", function () {
  this.timeout(30_000);

  beforeEach(async () => {
    await table.delete().run();
    await table.insert({ _id: ID, stage: "before", args: ["before"] }).run();
  });

  it("writes null over the value a taken key holds, as @antelopejs/mongodb 1.9.4 does", async () => {
    const row = await Upserted({
      _id: ID,
      stage: undefined,
      args: undefined,
      nested: { gone: undefined, kept: 3 },
    });
    expect(row).to.deep.include(
      AsRead<Merged>(
        { _id: ID, stage: null, args: null, nested: { gone: null, kept: 3 } },
        ["stage"],
      ),
    );
  });

  it("stores null for a new key", async () => {
    const row = await Upserted({ _id: "new", args: undefined });
    expect(row).to.deep.include({ _id: "new", args: null });
  });
});
