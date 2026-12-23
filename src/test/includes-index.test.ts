import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetDialect, Read } from "../connection";
import { type Sql, sql } from "../statement";
import { WaitForIndexes } from "../implementations/database/schema";
import { Compiled } from "./compiled";
import { OnPostgres, OnSqlite } from "./native-sql";
import { IndexesRead, IndexName } from "./plans";
import { Analyze } from "./tables";

const SCHEMA_ID = "includes_index";
const INSTANCE = "one";
const ROWS = 1500;

interface Item {
  _id: string;
  tags: string[];
}

const schema = new Schema<{ items: Item }>(SCHEMA_ID, {
  items: {
    fields: { tags: "string[]" },
    indexes: { tags: { multi: true } },
  },
});

function Items() {
  return schema.instance(INSTANCE).table("items");
}

const USED_KEY_PARTS = /"(?:used_key_parts|key_columns)":\s*\[[^\]]*\]/g;

/**
 * The key parts the server's plan for `statement` reads, as the plan spells them: `used_key_parts`
 * in MySQL 8.4's plan, and `key_columns` in the plan of 9.7.
 */
async function KeyPartsUsed(statement: Sql): Promise<string[]> {
  const [row] = await Read(sql`EXPLAIN FORMAT=JSON ${statement}`);
  const text = row.get("EXPLAIN");
  return String(text).match(USED_KEY_PARTS) ?? [];
}

const ELEMENTS_PART = /as char\(512\) array/;

/**
 * How many element-wise indexes the plan for `query` reads, a multi-valued key part on MySQL and a
 * GIN index on PostgreSQL: one where the engine builds the index, none where it has no such index and
 * the rows are tested one by one.
 */
async function ElementsRead(query: Parameters<typeof Compiled>[0]) {
  if (OnPostgres() || OnSqlite()) {
    const indexes = await IndexesRead(Compiled(query));
    return indexes.filter((index) => index === IndexName("items", "tags"))
      .length;
  }
  const parts = await KeyPartsUsed(Compiled(query));
  return parts.filter((part) => ELEMENTS_PART.test(part)).length;
}

describe("a membership test on a column with a multi-valued index", function () {
  this.timeout(60_000);

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Items()
      .insert(
        Array.from({ length: ROWS }, (_, n) => ({
          _id: `i${n}`,
          tags: [`tag-${n}`, `tag-${n + 1}`],
        })),
      )
      .run();
    await WaitForIndexes(SCHEMA_ID);
    await Analyze(SCHEMA_ID);
  });

  it("reads the index's elements for `includes`, and finds the same rows", async () => {
    const query = Items().filter((row) => row.key("tags").includes("tag-7"));
    expect(await ElementsRead(query)).to.equal(
      GetDialect().indexes.elements.supported ? 1 : 0,
    );
    const found = await query.run();
    expect(found.map((item) => item._id).sort()).to.deep.equal(["i6", "i7"]);
  });

  it("reads the index's elements for a key looked up in a `multi` index", async () => {
    const query = Items().getAll("tag-7", "tags");
    expect(await ElementsRead(query)).to.equal(
      GetDialect().indexes.elements.supported ? 1 : 0,
    );
    const found = await query.run();
    expect(found.map((item) => item._id).sort()).to.deep.equal(["i6", "i7"]);
  });
});
