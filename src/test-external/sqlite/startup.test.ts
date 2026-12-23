import { existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect } from "chai";
import { ListRelations } from "@antelopejs/interface-database-catalog";

import { GetOptions, type ResolvedOptions } from "../../config";
import { Connect, Read } from "../../connection";
import { Info } from "../../implementations/catalog";
import { sql } from "../../statement";

const EXTERNAL = "external";

async function Refusal<T>(work: () => PromiseLike<T>): Promise<string> {
  try {
    await work();
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return err.message;
  }
  throw new Error("the call was expected to be refused");
}

describe("an external instance over a file of another name", function () {
  this.timeout(30_000);
  let original: Pick<ResolvedOptions, "url" | "catalog">;
  let folder: string;
  let missing: string;

  function UrlOfOneTable(name: string): string {
    const file = path.join(folder, name);
    const database = new DatabaseSync(file);
    database.exec("CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY)");
    database.close();
    return `sqlite:${file}`;
  }

  before(() => {
    const { url, catalog } = GetOptions();
    original = { url, catalog };
    folder = path.dirname(new URL(url).pathname);
    missing = path.join(folder, "missing.db");
  });

  after(() => Connect({ mode: EXTERNAL, ...original }));

  it("refuses to start on a file that does not exist, and makes none", async () => {
    const message = await Refusal(() =>
      Connect({
        mode: EXTERNAL,
        url: `sqlite:${missing}`,
        catalog: { enabled: false },
      }),
    );
    expect(message).to.contain("ENOENT").and.to.contain(missing);
    expect(existsSync(missing)).to.equal(false);
  });

  it("starts with the catalog enabled, and Info() and a query refuse with the reason", async () => {
    await Connect({
      mode: EXTERNAL,
      url: `sqlite:${missing}`,
      catalog: { enabled: true },
    });
    const expected = `not connected: there is no file at ${missing} (ENOENT)`;
    expect(await Refusal(() => Info())).to.contain(expected);
    expect(await Refusal(() => Read(sql`SELECT 1`))).to.contain(expected);
  });

  it("reads the tables of a file called main.db, though SQLite has a schema of that name", async () => {
    const url = UrlOfOneTable("main.db");
    await Connect({ mode: EXTERNAL, url, catalog: { enabled: true } });
    const listed = await ListRelations();
    expect(listed.map(({ schema, name }) => [schema, name])).to.deep.equal([
      ["main", "orders"],
    ]);
    const rows = await Read(sql`SELECT count(*) AS n FROM "main"."orders"`);
    expect(rows[0].get("n")).to.equal(0);
  });

  it("refuses a file called temp.db, and says to rename it", async () => {
    const url = UrlOfOneTable("temp.db");
    const message = await Refusal(() =>
      Connect({ mode: EXTERNAL, url, catalog: { enabled: false } }),
    );
    expect(message).to.contain("SQLite keeps the name 'temp' for itself");
  });

  it("refuses a database in memory, which is empty when it opens", async () => {
    expect(
      await Refusal(() =>
        Connect({
          mode: EXTERNAL,
          url: "sqlite::memory:",
          catalog: { enabled: false },
        }),
      ),
    ).to.contain("name its file in the url");
  });
});
