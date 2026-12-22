import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { Read, type Row } from "../connection";
import { ident, sql } from "../statement";
import { WaitForIndexes } from "../implementations/database/schema";
import { MAX_KEY_CHARS } from "../implementations/database/utils";
import { Compiled } from "./compiled";
import { PhysicalTable, Run } from "./tables";

const SCHEMA_ID = "lookup_list";
const INSTANCE = "one";
const OTHER_INSTANCE = "two";
const BOOKS = 1000;

interface Book {
  _id: string;
  slug: string;
  pages: number;
}

/** What a list field can hold in the table, where a write checks no type. */
type Stored = (string | number | null)[] | string | number | null;

interface Reader {
  _id: string;
  ids?: Stored;
  pages?: Stored;
}

const schema = new Schema<{ books: Book; readers: Reader }>(SCHEMA_ID, {
  books: {
    fields: { slug: "string", pages: "number" },
    indexes: { slug: { fields: ["slug"] }, pages: { fields: ["pages"] } },
  },
  readers: { fields: { ids: "string[]", pages: "number[]" }, indexes: {} },
});

function Books(instance = INSTANCE) {
  return schema.instance(instance).table("books");
}

function Readers() {
  return schema.instance(INSTANCE).table("readers");
}

/** Books a comparison looser than JSON's would confuse with one another. */
const LOOKALIKES: Book[] = ["a", "A", "a ", "á", "5"].map((text, n) => ({
  _id: text,
  slug: text,
  pages: 5000 + n,
}));

/** Two slugs that share more characters than the slug's key column holds. */
const LONG_SLUGS = ["x", "y"].map((end) => `${"s".repeat(700)}${end}`);
const LONG_BOOKS: Book[] = LONG_SLUGS.map((slug, n) => ({
  _id: `long-${n}`,
  slug,
  pages: 6000 + n,
}));

/** An id as long as the column holds, which a longer text in a list starts with. */
const LONGEST_ID = "i".repeat(MAX_KEY_CHARS);
const LONGEST: Book = { _id: LONGEST_ID, slug: "longest", pages: 7000 };

const NUMBERED: Book[] = Array.from({ length: BOOKS }, (_, n) => ({
  _id: `b${String(n).padStart(4, "0")}`,
  slug: `slug-${n}`,
  pages: n,
}));

const ALL_BOOKS = [...NUMBERED, ...LOOKALIKES, ...LONG_BOOKS, LONGEST];

/** What one reader's list holds, and the books it names in the order a lookup answers them. */
interface Listed {
  readonly reader: string;
  readonly stored?: Stored;
  readonly found: readonly string[];
}

const BY_ID: readonly Listed[] = [
  {
    reader: "repeated",
    stored: ["b0009", "missing", "b0003", "b0009"],
    found: ["b0003", "b0009"],
  },
  { reader: "absent", found: [] },
  { reader: "empty", stored: [], found: [] },
  { reader: "null", stored: null, found: [] },
  { reader: "null element", stored: [null, "b0002"], found: ["b0002"] },
  { reader: "scalar", stored: "b0003", found: ["b0003"] },
  { reader: "number", stored: [5], found: [] },
  { reader: "text", stored: ["5"], found: ["5"] },
  { reader: "lookalike", stored: ["a"], found: ["a"] },
  { reader: "spaced", stored: ["a "], found: ["a "] },
  { reader: "longest", stored: [LONGEST_ID], found: [LONGEST_ID] },
  { reader: "too long", stored: [`${LONGEST_ID}i`], found: [] },
];

const BY_PAGES: readonly Listed[] = [
  { reader: "pages text", stored: ["7"], found: [] },
  { reader: "pages number", stored: [7.5, 7, 7], found: ["b0007"] },
  { reader: "pages scalar", stored: 8, found: ["b0008"] },
  { reader: "pages mixed", stored: ["b0001", 9, null], found: ["b0009"] },
];

const BY_SLUG: Listed = {
  reader: "slugs",
  stored: ["slug-4", LONG_SLUGS[1], "slug-1"],
  found: ["b0001", "b0004", "long-1"],
};

async function Found(
  listed: readonly Listed[],
  key: "ids" | "pages",
  other: "_id" | "slug" | "pages",
): Promise<unknown[]> {
  const rows = await Readers()
    .lookup(Books(), key, other)
    .map((reader) => ({
      reader: reader.key("_id"),
      found: reader.key(key),
    }))
    .run();
  const found = new Map(rows.map((row) => [row.reader, row]));
  return listed.map(({ reader }) => found.get(reader));
}

function Expected(listed: readonly Listed[]): unknown[] {
  return listed.map(({ reader, found }) => ({
    reader,
    found: found.map((id) => ({
      ...ALL_BOOKS.find((book) => book._id === id),
      _instance: INSTANCE,
    })),
  }));
}

function Text(row: Row, column: string): string {
  const cell = row.get(column);
  return Buffer.isBuffer(cell) ? cell.toString("utf8") : String(cell);
}

/** The indexes a plan looks rows up in by the instance and one value more. */
async function LookedUpIn(
  key: "ids" | "pages",
  other: "_id" | "slug" | "pages",
): Promise<string[]> {
  const plan = await Read(
    sql`EXPLAIN FORMAT=TRADITIONAL ${Compiled(Readers().lookup(Books(), key, other))}`,
  );
  return plan
    .filter((row) => Text(row, "ref").startsWith("const,"))
    .map((row) => Text(row, "key"));
}

describe("a lookup of a list key on a real server", function () {
  this.timeout(60_000);

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await schema.createInstance(OTHER_INSTANCE).run();
    await Books().insert(ALL_BOOKS).run();
    await Books(OTHER_INSTANCE)
      .insert({ _id: "missing", slug: "slug-1", pages: 1 })
      .run();
    await Readers()
      .insert([
        ...[...BY_ID, BY_SLUG].map(({ reader, stored }) => ({
          _id: reader,
          ids: stored,
        })),
        ...BY_PAGES.map(({ reader, stored }) => ({
          _id: reader,
          pages: stored,
        })),
      ])
      .run();
    await WaitForIndexes(SCHEMA_ID);
    await Run(sql`ANALYZE TABLE ${ident(PhysicalTable(SCHEMA_ID, "books"))}`);
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
    await schema.destroyInstance(OTHER_INSTANCE).run();
  });

  it("reads the looked-up table by an index for each element, not whole for each row", async () => {
    expect(await LookedUpIn("ids", "_id")).to.deep.equal(["PRIMARY"]);
    expect(await LookedUpIn("ids", "slug")).to.deep.equal(["slug"]);
    expect(await LookedUpIn("pages", "pages")).to.deep.equal(["pages"]);
  });

  it("finds the rows a list equals as JSON, each once, a stored scalar as a list of itself", async () => {
    expect(await Found(BY_ID, "ids", "_id")).to.deep.equal(Expected(BY_ID));
  });

  it("tells a number from its text on a number column", async () => {
    expect(await Found(BY_PAGES, "pages", "pages")).to.deep.equal(
      Expected(BY_PAGES),
    );
  });

  it("tells two values apart past the width of the index's key column", async () => {
    expect(await Found([BY_SLUG], "ids", "slug")).to.deep.equal(
      Expected([BY_SLUG]),
    );
  });
});
