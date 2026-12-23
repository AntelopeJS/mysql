import { existsSync } from "node:fs";
import path from "node:path";
import { expect } from "chai";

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

describe("an external instance over a file it cannot open", function () {
  this.timeout(30_000);
  let original: Pick<ResolvedOptions, "url" | "catalog">;
  let missing: string;

  before(() => {
    const { url, catalog } = GetOptions();
    original = { url, catalog };
    missing = path.join(path.dirname(new URL(url).pathname), "missing.db");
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
