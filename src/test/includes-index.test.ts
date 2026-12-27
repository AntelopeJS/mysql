import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetDialect, Read } from "../connection";
import { type Sql, sql } from "../statement";
import { WaitForIndexes } from "../implementations/database/schema";
import { Compiled } from "./compiled";
import { OnMysql } from "./native-sql";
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
  if (!OnMysql()) {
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

describe("rows whose list in a `multi` index is empty", function () {
  this.timeout(60_000);

  const TENANT = "empty_lists";
  const EMPTY = 100;
  const HELD = 200;
  const NOTE_TOO_LONG_TO_SCAN = "n".repeat(2000);

  interface Post {
    _id: string;
    tags: string[];
    note: string;
    seen: number;
  }

  const posts = new Schema<{ posts: Post }>("empty_multi_lists", {
    posts: {
      fields: { tags: "string[]", note: "string", seen: "number" },
      indexes: { tags: { multi: true } },
    },
  });
  const Posts = () => posts.instance(TENANT).table("posts");

  before(async () => {
    for (const instance of [TENANT, "beside", "besides"]) {
      await posts.createInstance(instance).run();
      await posts
        .instance(instance)
        .table("posts")
        .insert(
          Array.from({ length: EMPTY + HELD }, (_, n) => ({
            _id: `p${n}`,
            tags: n % 3 === 0 ? [] : ["held"],
            note: NOTE_TOO_LONG_TO_SCAN,
            seen: 0,
          })),
        )
        .run();
    }
    await WaitForIndexes("empty_multi_lists");
    await Analyze("empty_multi_lists", "posts");
  });

  it("are read, counted, updated and deleted with the others", async () => {
    expect(await Posts().run()).to.have.length(EMPTY + HELD);
    expect(await Posts().count().run()).to.equal(EMPTY + HELD);
    const held = Posts().filter((post) => post.key("tags").includes("held"));
    expect(await held.count().run()).to.equal(HELD);
    const free = Posts().filter((post) =>
      post.key("tags").includes("held").not(),
    );
    expect(await free.count().run()).to.equal(EMPTY);
    expect(await Posts().update({ seen: 1 }).run()).to.equal(EMPTY + HELD);
    expect(await Posts().delete().run()).to.equal(EMPTY + HELD);
    expect(await Posts().getAll("p0").run()).to.deep.equal([]);
  });
});
