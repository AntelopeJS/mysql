import { expect } from "chai";
import { DuplicateKeyError } from "@antelopejs/interface-database";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { Read } from "../../connection";
import { Schemas, WaitForIndexes } from "../../implementations/database/schema";
import { param, sql } from "../../statement";
import { Compiled } from "../compiled";
import { IndexName, IndexesRead } from "../plans";
import { Analyze, PhysicalTable, Run, StoredTable } from "../tables";

interface Item {
  _id?: string;
  sku?: string;
  price?: number;
  meta?: { code?: string };
}

const SCHEMA_ID = "sqlserver_indexes";

const FIELDS = { sku: "string", price: "number", meta: "object" } as const;

const UNIQUE: SchemaDefinition = {
  items: {
    fields: FIELDS,
    indexes: {
      sku: { unique: true },
      pair: { fields: ["price", "meta.code"], unique: true },
    },
  },
};

const BARE: SchemaDefinition = { items: { fields: FIELDS, indexes: {} } };

async function Register(
  definition: SchemaDefinition,
): Promise<Schema<{ items: Item }>> {
  const schema = new Schema<{ items: Item }>(SCHEMA_ID, definition);
  await WaitForIndexes(SCHEMA_ID);
  return schema;
}

/** The columns the server computes for the table's indexes. */
async function ComputedColumns(): Promise<number> {
  const [row] = await Read(
    sql`SELECT COUNT(*) AS n FROM sys.computed_columns WHERE object_id = OBJECT_ID(${param(PhysicalTable(SCHEMA_ID))})`,
  );
  return Number(row.get("n"));
}

/** How many characters of a text the one column computed for an index keeps. */
async function KeptCharacters(): Promise<number> {
  const [row] = await Read(
    sql`SELECT MAX(max_length) / 2 AS n FROM sys.computed_columns WHERE object_id = OBJECT_ID(${param(PhysicalTable(SCHEMA_ID))})`,
  );
  return Number(row.get("n"));
}

/** What a write was refused with, or nothing where it was taken. */
async function Refusal<T>(work: PromiseLike<T>): Promise<Error | undefined> {
  try {
    await work;
    return undefined;
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return error;
  }
}

describe("indexes on SQL Server", function () {
  this.timeout(60_000);

  beforeEach(() => Run(sql`DROP TABLE IF EXISTS ${StoredTable(SCHEMA_ID)}`));
  afterEach(() => {
    Schemas.unregister(SCHEMA_ID);
  });

  it("keeps any number of rows with no value in a unique index, whose NULLs the server holds for equal", async () => {
    const schema = await Register(UNIQUE);
    const items = schema.instance().table("items");
    await items.insert([{ price: 1 }, { price: 2 }, { price: 1 }]).run();
    await items.insert([{ sku: "a", meta: { code: "x" } }]).run();
    await items.insert([{ sku: "b", meta: { code: "x" } }]).run();
    expect(await items.count().run()).to.equal(5);
    expect(await Refusal(items.insert({ sku: "a" }).run())).to.be.instanceOf(
      DuplicateKeyError,
    );
  });

  it("refuses a second row of one compound key, and takes one that differs in either part", async () => {
    const schema = await Register(UNIQUE);
    const items = schema.instance().table("items");
    await items.insert({ price: 1, meta: { code: "x" } }).run();
    await items.insert({ price: 1, meta: { code: "y" } }).run();
    await items.insert({ price: 2, meta: { code: "x" } }).run();
    expect(
      await Refusal(items.insert({ price: 1, meta: { code: "x" } }).run()),
    ).to.be.instanceOf(DuplicateKeyError);
  });

  it("drops the columns it computed for an index with the index", async () => {
    await Register(UNIQUE);
    expect(await ComputedColumns()).to.be.above(0);
    Schemas.unregister(SCHEMA_ID);
    await Register(BARE);
    expect(await ComputedColumns()).to.equal(0);
  });

  it("refuses a value too long for a unique index by its field, and stores nothing", async () => {
    const schema = await Register(UNIQUE);
    const items = schema.instance().table("items");
    const refused = await Refusal(
      items.insert({ sku: "s".repeat(3000) }).run(),
    );
    expect(String(refused)).to.match(
      /The value of 'sku' is longer than \d+ characters unique index 'sku' on 'sqlserver_indexes\.items' can hold/,
    );
    expect(await items.count().run()).to.equal(0);
  });

  it("finds a text longer than an index holds, and none that only starts like it", async () => {
    const schema = await Register({
      items: { fields: FIELDS, indexes: { sku: {} } },
    });
    const items = schema.instance().table("items");
    const long = "s".repeat(5000);
    await items
      .insert([
        { _id: "one", sku: `${long}1` },
        { _id: "two", sku: `${long}2` },
      ])
      .run();
    const found = await items.getAll(`${long}2`, "sku").run();
    expect(found.map(({ _id }) => _id)).to.deep.equal(["two"]);
  });

  it("tells a text from the same text with a space after it, which the server compares as equal", async () => {
    const schema = await Register({
      items: { fields: FIELDS, indexes: { sku: {} } },
    });
    const items = schema.instance().table("items");
    await items
      .insert([
        { _id: "bare", sku: "a" },
        { _id: "spaced", sku: "a " },
      ])
      .run();
    const found = await items.filter((item) => item.key("sku").eq("a")).run();
    expect(found.map(({ _id }) => _id)).to.deep.equal(["bare"]);
    const byIndex = await items.getAll("a ", "sku").run();
    expect(byIndex.map(({ _id }) => _id)).to.deep.equal(["spaced"]);
    const others = await items.filter((item) => item.key("sku").ne("a")).run();
    expect(others.map(({ _id }) => _id)).to.deep.equal(["spaced"]);
  });

  it("reads the index of a member of a JSON column", async () => {
    const schema = await Register({
      items: { fields: FIELDS, indexes: { code: { fields: ["meta.code"] } } },
    });
    const items = schema.instance().table("items");
    await items
      .insert(
        Array.from({ length: 500 }, (_, n) => ({ meta: { code: `c-${n}` } })),
      )
      .run();
    await Analyze(SCHEMA_ID);
    const query = items.filter((item) =>
      item.key("meta").key("code").eq("c-7"),
    );
    expect(await query.count().run()).to.equal(1);
    expect(await IndexesRead(Compiled(query))).to.include(
      IndexName("items", "code"),
    );
  });
});

describe("the width an index of SQL Server cuts a text to", function () {
  this.timeout(60_000);

  before(() => Run(sql`DROP TABLE IF EXISTS ${StoredTable(SCHEMA_ID)}`));
  after(() => {
    Schemas.unregister(SCHEMA_ID);
  });

  it("tells apart texts that agree on every character the index keeps, or on all but the last", async () => {
    const schema = await Register({
      items: { fields: FIELDS, indexes: { sku: {} } },
    });
    const items = schema.instance().table("items");
    const kept = await KeptCharacters();
    const short = "s".repeat(kept - 1);
    const rows = {
      short,
      spaced: `${short} `,
      whole: `${short}s`,
      longer: `${short}ss`,
      other: `${short}st`,
    };
    await items
      .insert(Object.entries(rows).map(([_id, sku]) => ({ _id, sku })))
      .run();
    for (const [_id, sku] of Object.entries(rows)) {
      const filtered = items.filter((item) => item.key("sku").eq(sku));
      const named = items.getAll(sku, "sku");
      expect((await filtered.run()).map((row) => row._id)).to.deep.equal([_id]);
      expect((await named.run()).map((row) => row._id)).to.deep.equal([_id]);
    }
    const two = await items.getAll([short, rows.longer], "sku").run();
    expect(two.map((row) => row._id)).to.have.members(["longer", "short"]);
  });
});
