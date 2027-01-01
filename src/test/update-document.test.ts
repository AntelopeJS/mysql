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

interface Tagged {
  _id: string;
  tags?: string[];
}

const tagged = new Schema<{ tagged: Tagged }>("update_list", {
  tagged: { fields: { tags: "string[]" }, indexes: {} },
})
  .instance("tenant")
  .table("tagged");

const TAGGED: Tagged[] = [
  { _id: "a", tags: ["x", "y"] },
  { _id: "b", tags: ["b"] },
  { _id: "c", tags: [] },
  { _id: "d" },
];

/** One way to pick the rows an update of `tags` writes, and the ids of those it changes. */
interface ListUpdate {
  selection: string;
  rows: () => { update(value: Partial<Tagged>): { run(): Promise<number> } };
  tags: string[];
  changed: string[];
}

const LIST_UPDATES: ListUpdate[] = [
  {
    selection: "the whole table, one row with no list",
    rows: () => tagged,
    tags: ["x", "y"],
    changed: ["b", "c", "d"],
  },
  {
    selection: "a filter",
    rows: () => tagged.filter((row) => row.key("_id").eq("b")),
    tags: ["x", "y"],
    changed: ["b"],
  },
  {
    selection: "getAll",
    rows: () => tagged.getAll(["a", "b"]),
    tags: ["x", "y"],
    changed: ["b"],
  },
  {
    selection: "a slice",
    rows: () => tagged.orderBy("_id").slice(1, 2),
    tags: ["x", "y"],
    changed: ["b", "c"],
  },
  {
    selection: "getAll, of the list the row holds",
    rows: () => tagged.getAll(["a"]),
    tags: ["x", "y"],
    changed: [],
  },
  {
    selection: "a filter, of the empty list the row holds",
    rows: () => tagged.filter((row) => row.key("_id").eq("c")),
    tags: [],
    changed: [],
  },
];

describe("update of a list field on many rows", function () {
  this.timeout(30_000);

  beforeEach(async () => {
    await tagged.delete().run();
    await tagged.insert(TAGGED).run();
  });

  for (const { selection, rows, tags, changed } of LIST_UPDATES) {
    it(`through ${selection} answers the rows it changed, where MariaDB crashed comparing the lists`, async () => {
      expect(await rows().update({ tags }).run()).to.equal(changed.length);
      const stored = await tagged.orderBy("_id").run();
      const Listed = ({ _id, tags }: Tagged) => ({ _id, tags: tags ?? null });
      expect(stored.map(Listed)).to.deep.equal(
        TAGGED.map((row) =>
          Listed(changed.includes(row._id) ? { ...row, tags } : row),
        ),
      );
    });
  }
});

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
