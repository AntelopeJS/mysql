import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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

describe("A SQLite file of another program, which is not in WAL mode", () => {
  const LOCK_TIMEOUT_MS = 150;
  const COUNTED = sql`SELECT id FROM "shared"."kept"`;
  let folder: string;
  let other: DatabaseSync;
  let driver: Driver;

  beforeEach(async () => {
    folder = mkdtempSync(path.join(tmpdir(), "sqlite-driver-"));
    const file = path.join(folder, "shared.db");
    other = new DatabaseSync(file);
    other.exec("CREATE TABLE kept (id integer); INSERT INTO kept VALUES (1)");
    driver = await WithOptions(
      { mode: "external", url: `sqlite:${file}` },
      () => Open({ ...GetOptions(), pool: { lockTimeoutMs: LOCK_TIMEOUT_MS } }),
    );
    (await driver.acquire()).release();
    other.exec("BEGIN EXCLUSIVE");
  });

  afterEach(async () => {
    await driver.end();
    other.close();
    rmSync(folder, { recursive: true });
  });

  it("is read by a cursor once the program has written", async () => {
    const reader = await driver.acquire();
    const opening = reader.stream(COUNTED, 1);
    setTimeout(() => other.exec("COMMIT"), LOCK_TIMEOUT_MS / 3);
    const rows = await opening;
    expect((await rows.next(2)).map((row) => row.get("id"))).to.deep.equal([1]);
    await rows.close();
  });

  it("is left unlocked by a cursor that gave up on it", async () => {
    const reader = await driver.acquire();
    const refused = await reader
      .stream(COUNTED, 1)
      .catch((error: unknown) => error);
    expect(String(refused)).to.match(/locked/);
    other.exec("COMMIT");
    const next = await driver.acquire();
    expect(await next.read(COUNTED)).to.have.length(1);
    other.exec("INSERT INTO kept VALUES (2)");
    next.release();
  });
});
