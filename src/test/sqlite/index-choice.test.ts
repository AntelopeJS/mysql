import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";
import type { StagedObject } from "@antelopejs/interface-database/common";

import { WaitForIndexes } from "../../implementations/database/schema";
import { Compiled } from "../compiled";
import { IndexName, IndexesRead } from "../plans";

const SCHEMA_ID = "index_choice";
const ROWS = 500;

interface Item {
  _id: string;
  title: string;
  n: number;
  note: string;
}

const schema = new Schema<{ items: Item }>(SCHEMA_ID, {
  items: {
    fields: { title: "string", n: "number", note: "string" },
    indexes: { title: {}, n: {} },
  },
});
const items = () => schema.instance("large").table("items");

/** The index a query reads, by the name the schema gives it. */
async function Read(query: StagedObject): Promise<string[]> {
  const read = await IndexesRead(Compiled(query));
  return ["_id", "title", "n"].filter((name) =>
    read.includes(IndexName("items", name)),
  );
}

describe("the index SQLite picks, whatever rows a table holds", function () {
  this.timeout(30_000);

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await items().delete().run();
    await items()
      .insert(
        Array.from({ length: ROWS }, (_, n) => ({
          title: `title ${n}`,
          n,
          note: `note ${n}`,
        })),
      )
      .run();
  });

  it("is the one of the field compared for equality, beside a range over another", async () => {
    const rows = items()
      .filter((item) => item.key("n").gt(1))
      .filter((item) => item.key("title").eq("title 7"));
    expect(await Read(rows)).to.deep.equal(["title"]);
  });

  it("is the primary key's for a field with no index, and never an index of another field", async () => {
    const rows = items().filter((item) => item.key("note").eq("note 7"));
    expect(await Read(rows)).to.deep.equal(["_id"]);
  });

  it("is the one a sorted page comes in the order of", async () => {
    expect(await Read(items().orderBy("title").slice(0, 10))).to.deep.equal([
      "title",
    ]);
  });
});
