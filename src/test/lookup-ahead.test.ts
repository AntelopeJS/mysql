import { expect } from "chai";
import {
  Schema,
  type TableDefinition,
} from "@antelopejs/interface-database/schema";

import { Schemas, WaitForIndexes } from "../implementations/database/schema";
import { Compiled } from "./compiled";
import { OnMysql, OnPostgres, OnSqlite } from "./native-sql";
import { IndexesRead, RowsRead, RowsReadByWrite } from "./plans";
import { Analyze } from "./tables";

interface Author {
  _id: string;
  code: string;
  rank: number;
}

interface Post {
  _id: string;
  author: string;
  title: string;
  rank: number;
  score: number | null;
  note?: number;
}

const SCHEMA_ID = "lookup_ahead";
const INSTANCE = "one";
const AUTHORS = 40;
const POSTS = 400;
const PAGE = 20;

const schema = new Schema<{ authors: Author; posts: Post }>(SCHEMA_ID, {
  authors: { fields: { code: "string", rank: "number" }, indexes: {} },
  posts: {
    fields: {
      author: "string",
      title: "string",
      rank: "number",
      score: "number",
    },
    indexes: { rank: {} },
  },
});

function Id(prefix: string, n: number): string {
  return `${prefix}-${String(n).padStart(3, "0")}`;
}

/** Posts whose ranks run against their ids, the first {@link AUTHORS} of them by an author that is there. */
const ALL_POSTS = Array.from({ length: POSTS }, (_, n): Post => ({
  _id: Id("post", n),
  author: Id("code", n),
  title: n % 2 === 0 ? "even" : "odd",
  rank: POSTS - n,
  score: n % 3 === 0 ? null : n % 5,
  note: n,
}));

function Posts() {
  return schema.instance(INSTANCE).table("posts");
}

/** Every post with its author, found by a key no index holds, so that each lookup reads every author. */
function WithAuthor(posts = Posts()) {
  return posts.lookup(
    schema.instance(INSTANCE).table("authors"),
    "author",
    "code",
  );
}

type Looked = ReturnType<typeof WithAuthor>;

async function Ids(posts: Looked): Promise<string[]> {
  return (await posts.run()).map(({ _id }) => _id);
}

function IdsOf(posts: readonly Post[]): string[] {
  return posts.map(({ _id }) => _id);
}

/** The most rows one step of the statement reads on PostgreSQL, and all it reads on MySQL and MariaDB. */
function Read(posts: Looked): Promise<number> {
  const statement = Compiled(posts);
  return OnPostgres() ? RowsReadByWrite(statement) : RowsRead(statement);
}

describe("a list that looks its rows up before it chooses them", function () {
  this.timeout(60_000);

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await schema.createInstance(INSTANCE).run();
    await schema
      .instance(INSTANCE)
      .table("authors")
      .insert(
        Array.from({ length: AUTHORS }, (_, n) => ({
          _id: Id("author", AUTHORS - n),
          code: Id("code", n),
          rank: n,
        })),
      )
      .run();
    await Posts().insert(ALL_POSTS).run();
    await Analyze(SCHEMA_ID, "authors");
    await Analyze(SCHEMA_ID, "posts");
  });

  after(() => schema.destroyInstance(INSTANCE).run());

  const costs = {
    "sorted by an index": () => WithAuthor().orderBy("rank").slice(0, PAGE),
    "sorted by no index": () => WithAuthor().orderBy("score").slice(0, PAGE),
    filtered: () => WithAuthor().filter((post) => post.key("rank").le(PAGE)),
    "filtered, then sorted": () =>
      WithAuthor()
        .filter((post) => post.key("title").eq("odd"))
        .orderBy("rank")
        .slice(0, PAGE),
  } satisfies Record<string, () => Looked>;
  for (const [name, posts] of Object.entries(costs)) {
    it(`looks up the rows it keeps and no other: ${name}`, async function () {
      if (!OnPostgres() && !OnMysql()) {
        this.skip();
      }
      expect(await Read(posts())).to.be.below((POSTS * AUTHORS) / 4);
    });
  }

  it("answers the page with each row's own author, null for a missing one", async () => {
    const page = await WithAuthor()
      .orderBy("rank", "desc")
      .slice(AUTHORS - 2, 4)
      .run();
    expect(page.map(({ _id, author }) => [_id, author?.rank])).to.deep.equal([
      ["post-038", 38],
      ["post-039", 39],
      ["post-040", undefined],
      ["post-041", undefined],
    ]);
    expect(page[2].author).to.equal(null);
  });

  it("filters and sorts by what the lookup put in place of the key, not by the key", async () => {
    const found = WithAuthor().filter((post) =>
      post
        .key("author")
        .key("rank")
        .ge(AUTHORS - 3),
    );
    expect(await Ids(found.orderBy("rank"))).to.deep.equal([
      "post-039",
      "post-038",
      "post-037",
    ]);
    const missing = WithAuthor()
      .filter((post) =>
        post.key("author").key("code").default("none").eq("none"),
      )
      .orderBy("rank", "desc")
      .slice(0, 1);
    expect(await Ids(missing)).to.deep.equal([Id("post", AUTHORS)]);
    const [last] = await WithAuthor()
      .orderBy("rank")
      .orderBy("author", "desc")
      .slice(0, 1)
      .run();
    expect(last.author).to.not.equal(null);
  });

  it("filters the rows an earlier bound kept, not the rows it would keep of the filtered ones", async () => {
    const kept = WithAuthor()
      .orderBy("rank")
      .slice(0, 10)
      .filter((post) => post.key("title").eq("even"))
      .slice(1, 2);
    const last = [...ALL_POSTS].reverse().slice(0, 10);
    expect(await Ids(kept)).to.deep.equal(
      IdsOf(last.filter(({ title }) => title === "even").slice(1, 3)),
    );
  });

  it("filters by a field the schema does not declare", async () => {
    const noted = WithAuthor()
      .filter((post) => post.key("note").eq(7))
      .orderBy("rank")
      .slice(0, 5);
    expect(await Ids(noted)).to.deep.equal(["post-007"]);
  });

  it("answers each row once, page after page of a sort whose rows tie", async () => {
    const listed: string[] = [];
    for (let from = 0; from < POSTS; from += 50) {
      listed.push(
        ...(await Ids(WithAuthor().orderBy("score", "desc").slice(from, 50))),
      );
    }
    expect(listed).to.have.members(IdsOf(ALL_POSTS));
    expect(new Set(listed).size).to.equal(POSTS);
  });

  it("reads a number no document holds as the looked-up document does", async function () {
    if (!OnPostgres() && !OnSqlite()) {
      this.skip();
    }
    const endless = { ...ALL_POSTS[0], _id: "endless", score: Infinity };
    await Posts().insert(endless).run();
    try {
      const high = WithAuthor().filter((post) => post.key("score").gt(4));
      expect(await Ids(high)).to.deep.equal(OnSqlite() ? ["endless"] : []);
    } finally {
      await Posts().get("endless").delete().run();
    }
  });
});

const REDECLARED = "lookup_ahead_redeclared";

interface Visit {
  _id: string;
  city: string | null;
  guide: string;
}

const visits = new Schema<{ visits: Visit; guides: { _id: string } }>(
  REDECLARED,
  {
    visits: { fields: { guide: "string" }, indexes: {} },
    guides: { fields: {}, indexes: {} },
  },
);

async function DeclareVisits(fields: TableDefinition["fields"]) {
  await Schemas.register(REDECLARED, {
    visits: { fields, indexes: {} },
    guides: { fields: {}, indexes: {} },
  });
  await WaitForIndexes(REDECLARED);
}

describe("a looked-up list filtered by a field that was undeclared when some rows were written", function () {
  this.timeout(60_000);

  after(() => Schemas.unregister(REDECLARED));

  it("keeps the rows whose looked-up document holds the value on PostgreSQL", async function () {
    if (!OnPostgres()) {
      this.skip();
    }
    const instance = visits.instance();
    const looked = () =>
      instance.table("visits").lookup(instance.table("guides"), "guide", "_id");
    await DeclareVisits({ guide: "string" });
    await instance
      .table("visits")
      .insert([
        { _id: "null-first", city: null, guide: "none" },
        { _id: "null-kept", city: null, guide: "none" },
        { _id: "moved", city: "Bergen", guide: "none" },
      ])
      .run();
    await DeclareVisits({ guide: "string", city: "string" });
    await instance
      .table("visits")
      .get("null-first")
      .update({ city: "Bergen" })
      .run();
    const documents = await looked().orderBy("_id").run();
    const expected = documents.filter(({ city }) => city === "Bergen");
    const found = await looked()
      .filter((visit) => visit.key("city").eq("Bergen"))
      .orderBy("_id")
      .run();
    expect(found).to.deep.equal(expected);
    expect(found.map(({ _id }) => _id)).to.deep.equal(["moved", "null-first"]);
  });
});

describe("two lookups in a row", () => {
  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
  });

  it("read each looked-up table once on SQLite, not again wherever the second reads the first's row", async function () {
    if (!OnSqlite()) {
      this.skip();
    }
    const looked = WithAuthor().lookup(
      schema.instance(INSTANCE).table("authors"),
      "title",
      "code",
    );
    const read = await IndexesRead(Compiled(looked));
    expect(
      read.filter((index) => index.startsWith("authors")),
    ).to.have.lengthOf(2);
  });
});
