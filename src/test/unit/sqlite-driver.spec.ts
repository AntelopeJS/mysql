import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "chai";

import { GetOptions } from "../../config";
import { Open } from "../../dialect/sqlite/driver";
import { Connections } from "../../dialect/sqlite/driver/connections";
import { Handle } from "../../dialect/sqlite/driver/handle";
import type { Driver } from "../../driver";
import { sql } from "../../statement";
import { WithOptions } from "./spec-fixture";

describe("A database in memory", () => {
  it("holds its tables once the pool that made them has ended", async () => {
    const connect = () =>
      WithOptions({ url: "sqlite::memory:" }, () =>
        Open({ ...GetOptions(), pool: {} }),
      );
    const first = await connect();
    const maker = await first.acquire();
    await maker.apply(sql`CREATE TABLE outlives_a_pool (id integer)`);
    maker.release();
    await first.end();
    const second = await connect();
    const held = await second.acquire();
    expect(
      await held.write(sql`INSERT INTO outlives_a_pool VALUES (1)`),
    ).to.equal(1);
    await held.apply(sql`DROP TABLE outlives_a_pool`);
    held.release();
    await second.end();
  });
});

describe("The connections to a SQLite file", () => {
  let folder: string;
  let driver: Driver;

  beforeEach(async () => {
    folder = mkdtempSync(path.join(tmpdir(), "sqlite-driver-"));
    driver = await WithOptions(
      { url: `sqlite:${path.join(folder, "one.db")}` },
      () => Open({ ...GetOptions(), pool: { connectionLimit: 2 } }),
    );
    const held = await driver.acquire();
    await held.apply(sql`CREATE TABLE kept (id integer)`);
    held.release();
  });

  afterEach(async () => {
    await driver.end();
    rmSync(folder, { recursive: true });
  });

  it("take a cursor's back once, however often the cursor is closed", async () => {
    const reader = await driver.acquire();
    const rows = await reader.stream(sql`SELECT 1 AS one`, 1);
    await rows.close();
    await rows.close();
    const writer = await driver.acquire();
    const other = await driver.acquire();
    await writer.begin("session");
    await writer.write(sql`INSERT INTO kept VALUES (1)`);
    const [row] = await other.read(sql`SELECT count(*) AS n FROM kept`);
    expect(row.get("n")).to.equal(0);
    await writer.rollback();
    writer.release();
    other.release();
  });

  it("let the next writer in after a transaction that SQLite ended by itself", async () => {
    const writer = await driver.acquire();
    await writer.begin("session");
    await writer.apply(sql`ROLLBACK`);
    writer.destroy();
    const next = await driver.acquire();
    await next.begin("session");
    expect(await next.write(sql`INSERT INTO kept VALUES (1)`)).to.equal(1);
    await next.commit();
    next.release();
  });

  it("free the place of one that could not be opened", async () => {
    const answers = [
      () => Promise.reject(new Error("no such file")),
      () => Promise.resolve(new Handle({ kind: "memory" })),
    ];
    const connections = new Connections(
      () => answers.shift()?.() ?? Promise.reject(new Error("asked again")),
      1,
    );
    const failed = await connections.take().catch((error: unknown) => error);
    expect(String(failed)).to.contain("no such file");
    const handle = await connections.take();
    expect(handle.isInTransaction).to.equal(false);
    connections.give(handle, false);
  });
});
