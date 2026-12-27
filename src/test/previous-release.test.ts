import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions, type ResolvedOptions } from "../config";
import { Schemas, WaitForIndexes } from "../implementations/database/schema";
import type { TableName } from "../dialect/names";
import { Read } from "../connection";
import { ident, sql } from "../statement";
import { OnMysql, OnPostgres, OnSqlServer, OnSqlite } from "./native-sql";
import {
  Answers,
  type Book,
  DEFINITION,
  type Tables,
  WrittenByPublished,
} from "./previous-release";
import { Reconnect, Run, Snapshot, type TableSnapshot } from "./tables";
import { Pause } from "./watch";

const SCHEMA_ID = "previous-release";
const DATABASE = `ajs_previous_release_${process.pid}`;

/** Every table of the database, the module's own beside the schema's. */
async function StoredTables(): Promise<TableName[]> {
  const rows = await Read(
    OnPostgres()
      ? sql`SELECT schemaname AS namespace, tablename AS name FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2`
      : sql`SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY 1`,
  );
  return rows.map((row) => ({
    namespace: OnPostgres() ? String(row.get("namespace")) : undefined,
    table: String(row.get("name")),
  }));
}

/** Marks the row the module keeps in PostgreSQL's change log to know the log by, which no feed reads. */
const BIRTH = "born";

/** The definition and the rows of every table of the database. */
async function Stored(): Promise<Map<string, TableSnapshot>> {
  const tables = new Map<string, TableSnapshot>();
  for (const name of await StoredTables()) {
    const table = await Snapshot(name);
    tables.set(`${name.namespace ?? ""}.${name.table}`, {
      ...table,
      rows: table.rows.filter((cells) => !cells.includes(BIRTH)),
    });
  }
  return tables;
}

/**
 * The tables without the index over a list's elements, which MySQL keys on them first since this
 * module: it is built again under its name, and every other definition stays.
 */
function BesideElements(
  tables: ReadonlyMap<string, TableSnapshot>,
): Record<string, TableSnapshot> {
  const isKept = (cells: readonly string[]) =>
    !OnMysql() || !cells.includes("tags");
  return Object.fromEntries(
    [...tables].map(([name, table]) => [
      name,
      { ...table, indexes: table.indexes.filter(isKept) },
    ]),
  );
}

/** Whether no module published before this one wrote databases of the engine under test. */
function HasNoPredecessor(): boolean {
  return OnSqlite() || OnSqlServer();
}

function OnDatabase(options: ResolvedOptions): ResolvedOptions {
  const url = new URL(options.url);
  url.pathname = `/${DATABASE}`;
  return { ...options, url: url.toString() };
}

describe("a database the module's published predecessor wrote", function () {
  this.timeout(120_000);

  let restore: ResolvedOptions;
  let written: string;
  let stored: Map<string, TableSnapshot>;
  let schema: Schema<Tables>;

  before(async function () {
    if (HasNoPredecessor()) {
      this.skip();
    }
    restore = GetOptions();
    const published = OnPostgres()
      ? "@antelopejs/postgres"
      : "@antelopejs/mysql";
    await Run(sql`CREATE DATABASE ${ident(DATABASE)}`);
    const target = OnDatabase(restore);
    written = await WrittenByPublished(published, target.url, SCHEMA_ID);
    await Reconnect(target);
    stored = await Stored();
    schema = new Schema<Tables>(SCHEMA_ID, DEFINITION);
    await WaitForIndexes(SCHEMA_ID);
  });

  after(async () => {
    if (HasNoPredecessor()) {
      return;
    }
    Schemas.unregister(SCHEMA_ID);
    await Reconnect(restore);
    await Run(sql`DROP DATABASE ${ident(DATABASE)}`);
  });

  it("opens with no change to a table, an index, a trigger or a row", async () => {
    expect([...stored.keys()]).to.have.length.above(4);
    expect(BesideElements(await Stored())).to.deep.equal(
      BesideElements(stored),
    );
  });

  it("answers every read as the published module does", async () => {
    expect(JSON.parse(await Answers(schema))).to.deep.equal(
      JSON.parse(written),
    );
  });

  it("takes writes, and delivers them to a feed on the log it found", async () => {
    const books = schema.instance("one").table("books");
    const feed = books
      .filter((row) => row.key("isbn").eq("isbn-new"))
      .changes()
      .cursor();
    const event = feed.next();
    const book: Book = { _id: "book-new", title: "new", isbn: "isbn-new" };
    await Pause(1000);
    await books.insert(book).run();
    expect((await event).value?.newValue).to.include(book);
    await feed.return();
    await books.get("book-new").update({ pages: 3 }).run();
    expect((await books.get("book-new").run())?.pages).to.equal(3);
    await books.get("book-new").delete().run();
    expect(JSON.parse(await Answers(schema))).to.deep.equal(
      JSON.parse(written),
    );
  });

  it("converges a definition with one more field and index, and keeps every row", async () => {
    const wider = new Schema<Tables>(SCHEMA_ID, {
      ...DEFINITION,
      books: {
        fields: { ...DEFINITION.books.fields, origin: "string" },
        indexes: { ...DEFINITION.books.indexes, price: {} },
      },
    });
    await WaitForIndexes(SCHEMA_ID);
    const books = wider.instance("one").table("books");
    const moved = books.getAll("origin-2", "origin").orderBy("_id");
    expect((await moved.run()).map((book) => book._id)).to.deep.equal([
      "book-02",
      "book-07",
      "book-17",
      "book-22",
    ]);
    expect((await books.orderBy("price").nth(0).run())?._id).to.equal(
      "book-00",
    );
    expect(await books.count().run()).to.equal(23);
    const notes = wider.instance("one").table("notes");
    expect(await notes.count().run()).to.equal(30);
  });
});
