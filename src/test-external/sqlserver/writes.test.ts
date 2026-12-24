import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { WaitForSchemaReady } from "../../implementations/database/schema";
import { param, sql } from "../../statement";
import { Native, NativeWrite, RegisterSales, type SalesRow } from "../sales";
import { WriteFailure } from "../writes-fixture";
import { RunAsOwner } from "./owner";

const SALES = "sales";

/** What the documents of a client's text column hold. */
interface Held {
  a: string;
  b: number;
  c: (string | number | Record<string, string> | string[])[];
  d: { e?: null };
}

interface DocumentRow {
  _id: string;
  label?: string;
  doc: Held;
}

const DROP = "DROP TABLE IF EXISTS sales.w_watched, sales.w_watch_log";

describe("writes to a table of SQL Server with a trigger of the client's", function () {
  this.timeout(60_000);
  let schema: Schema<{ w_watched: SalesRow }>;
  const watched = () => schema.instance().table("w_watched");

  before(async () => {
    await RunAsOwner(
      DROP,
      "CREATE TABLE sales.w_watched (id int IDENTITY PRIMARY KEY, label nvarchar(20) NOT NULL, stamp rowversion)",
      "CREATE TABLE sales.w_watch_log (n int IDENTITY(1000, 1) PRIMARY KEY, label nvarchar(20))",
      "CREATE TRIGGER sales.w_watched_logs ON sales.w_watched AFTER INSERT, UPDATE, DELETE AS INSERT INTO sales.w_watch_log (label) SELECT COALESCE(i.label, d.label) FROM inserted AS i FULL JOIN deleted AS d ON d.id = i.id",
      "GRANT INSERT, UPDATE, DELETE ON sales.w_watched TO dms_client",
    );
    schema = new Schema<{ w_watched: SalesRow }>(SALES, {
      w_watched: {
        fields: { _id: "string", id: "number", label: "string" },
        indexes: {},
      },
    });
    await WaitForSchemaReady(SALES);
  });

  after(async () => {
    await RunAsOwner(DROP);
    await RegisterSales();
  });

  it("answer the keys of the table itself, whatever the trigger inserts elsewhere", async () => {
    const keys = await watched()
      .insert([{ label: "a" }, { label: "b" }, { label: "c" }])
      .run();
    expect(keys).to.deep.equal(["1", "2", "3"]);
    const [alone] = await watched().insert({ label: "d" }).run();
    expect(await watched().get(alone).run()).to.deep.equal({
      _id: "4",
      id: 4,
      label: "d",
    });
  });

  it("answer the rows they matched, not the ones the trigger wrote", async () => {
    const some = watched().filter((row) => row.key("id").le(2));
    expect(await some.update({ label: "x" }).run()).to.equal(2);
    expect(await some.delete().run()).to.equal(2);
    const logged = await Native(
      sql`SELECT label, COUNT(*) AS n FROM sales.w_watch_log GROUP BY label ORDER BY label`,
    );
    expect(logged).to.deep.equal([
      { label: "a", n: 1 },
      { label: "b", n: 1 },
      { label: "c", n: 1 },
      { label: "d", n: 1 },
      { label: "x", n: 4 },
    ]);
  });

  it("refuse a value longer than its column by the column, writing nothing", async () => {
    const failure = await WriteFailure(async () => {
      await watched()
        .insert({ label: "l".repeat(21) })
        .run();
    });
    expect(failure.kind).to.equal("invalid");
    expect(failure.fields).to.deep.equal(["label"]);
  });

  it("refuse a value for an identity column by the column", async () => {
    const failure = await watched()
      .insert({ id: 9, label: "e" })
      .run()
      .then(String, String);
    expect(failure).to.contain("sales.w_watched.id").and.contain("identity");
  });
});

/** A document as no JavaScript writes it: its spaces, its key order, its escapes, and numbers past a double. */
const SPELLED = String.raw`{ "b": 9007199254740993, "a": "\u00e9\/", "c": [1.50, {}, [], "1.5"], "d": { "e": null } }`;

describe("a document written back to a text column of SQL Server", function () {
  this.timeout(60_000);
  const DROP_DOCUMENTS = "DROP TABLE IF EXISTS sales.w_documents";
  let schema: Schema<{ w_documents: DocumentRow }>;
  const documents = () => schema.instance().table("w_documents");

  async function StoredText(): Promise<string> {
    const [row] = await Native(sql`SELECT doc FROM sales.w_documents`);
    return String(row.doc);
  }

  before(async () => {
    await RunAsOwner(
      DROP_DOCUMENTS,
      "CREATE TABLE sales.w_documents (id int PRIMARY KEY, label nvarchar(20), doc nvarchar(max) CHECK (ISJSON(doc) = 1))",
      "GRANT INSERT, UPDATE, DELETE ON sales.w_documents TO dms_client",
    );
    schema = new Schema<{ w_documents: DocumentRow }>(SALES, {
      w_documents: {
        fields: { _id: "string", label: "string", doc: "object" },
        indexes: {},
      },
    });
    await WaitForSchemaReady(SALES);
  });

  beforeEach(async () => {
    await RunAsOwner("DELETE FROM sales.w_documents");
    await NativeWrite(
      sql`INSERT INTO sales.w_documents VALUES (1, 'a', ${param(SPELLED)})`,
    );
  });

  after(async () => {
    await RunAsOwner(DROP_DOCUMENTS);
    await RegisterSales();
  });

  it("keeps the client's text where its values are the ones read", async () => {
    const stored = await documents().get("1").run();
    expect(await documents().get("1").update(stored).run()).to.equal(0);
    expect(
      await documents()
        .get("1")
        .update({ ...stored, label: "b" })
        .run(),
    ).to.equal(1);
    expect(await StoredText()).to.equal(SPELLED);
  });

  for (const [change, doc] of [
    ["a number", { a: "é/", b: 1, c: [1.5, {}, [], "1.5"], d: { e: null } }],
    [
      "a text for a number",
      { a: "é/", b: 2 ** 53, c: [1.5, {}, [], 1.5], d: { e: null } },
    ],
    [
      "a list for an object",
      { a: "é/", b: 2 ** 53, c: [1.5, [], [], "1.5"], d: { e: null } },
    ],
    ["an absent key", { a: "é/", b: 2 ** 53, c: [1.5, {}, [], "1.5"], d: {} }],
    [
      "a space at the end of a text",
      { a: "é/ ", b: 2 ** 53, c: [1.5, {}, [], "1.5"], d: { e: null } },
    ],
  ] satisfies [string, Held][]) {
    it(`writes a document that differs by ${change}`, async () => {
      expect(await documents().get("1").update({ doc }).run()).to.equal(1);
      expect(JSON.parse(await StoredText())).to.deep.equal(doc);
    });
  }
});
