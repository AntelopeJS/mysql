import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { setFlagsFromString } from "node:v8";
import { Schema } from "@antelopejs/interface-database/schema";
import type { SchemaDefinition } from "@antelopejs/interface-database/schema";

import { param, sql } from "../statement";
import type { TableName } from "../dialect/names";
import {
  AcquireConnection,
  Read,
  RegisterBeforeDisconnect,
} from "../connection";
import { GetOptions, type Options } from "../config";
import { CountOpenCursors } from "../implementations/database/cursors";
import { Schemas } from "../implementations/database/schema";
import {
  EndSession,
  NativeSql,
  OnSqlServer,
  OnSqlite,
  Padded,
  PoolOf,
} from "./native-sql";
import { IsInMemory } from "./sqlite/file";
import { StreamingSessions, WaitingAlters } from "./table-sessions";
import {
  NamesOn,
  Numbers,
  PhysicalName,
  Reconnect,
  Run,
  StoredTable,
} from "./tables";
import { TcpBufferBytes } from "./helpers/tcp-buffers";
import { SettlesWithin } from "./watch";

interface Item {
  _id: string;
  n: number;
  pad: string;
}

interface Tables {
  items: Item;
}

const DEFINITION: SchemaDefinition = {
  items: { fields: { n: "number", pad: "string" }, indexes: {} },
};

type ItemsTable = ReturnType<ReturnType<Schema<Tables>["instance"]>["table"]>;

const MEGABYTE = 1024 * 1024;
const BATCH = 100;
/**
 * The idle reclaim of the DDL tests, well past the wait for the \`ALTER\` to block: a cursor reclaimed
 * before the server shows the \`ALTER\` waiting would release its lock early.
 */
const IDLE_MS = 4000;
/** How early a timer may fire against `Date.now()`, both rounding to the millisecond. */
const TIMER_ROUNDING_MS = 1;
const COMPLETES_WITHIN_MS = 15_000;
const SAMPLE_EVERY = 2000;
const STALL_MS = 1000;
const POLL_MS = 20;
const ROW_PADDING = 3000;
/** The two loopback hops of a published Docker port: client to proxy, proxy to server. */
const LOOPBACK_HOPS = 2;
const BUFFER_HEADROOM = 1.25;

setFlagsFromString("--expose-gc");

/** Heap and buffers still reachable after a full collection: what the process holds, not what it garbaged. */
function Retained(): number {
  runInNewContext("gc()");
  const usage = process.memoryUsage();
  return usage.heapUsed + usage.arrayBuffers;
}

/** One schema over a table of `rows` rows, each `padding` characters wide, in the default instance. */
async function Seeded(
  schemaId: string,
  rows: number,
  padding: number,
): Promise<Schema<Tables>> {
  const schema = new Schema<Tables>(schemaId, DEFINITION);
  await schema.instance().table("items").get("absent").run();
  const places = String(rows).length;
  await Run(
    sql`INSERT INTO ${StoredTable(schemaId, "items")} (_id, _instance, n, pad, _extra) SELECT ${Padded(sql`n`, places)}, '', n, ${NativeSql().repeated("x", padding)}, '{}' FROM ${Numbers(places)} AS numbers WHERE n < ${param(rows)} ORDER BY n`,
  );
  return schema;
}

/**
 * One schema over a table whose cursor keeps its statement running on the server for as long as
 * it waits, on this host's buffer limits: runners raise them to 64 MB a side, which takes a result
 * of about 256 MB before the server blocks on the socket.
 */
async function SeededPastHostSocketBuffers(
  schemaId: string,
): Promise<Schema<Tables>> {
  const bytes = Math.max(
    16_000 * ROW_PADDING,
    BUFFER_HEADROOM * LOOPBACK_HOPS * TcpBufferBytes(),
  );
  return Seeded(schemaId, Math.ceil(bytes / ROW_PADDING), ROW_PADDING);
}

/** The options the live adapter runs with now, with `overrides` on top, connected again. */
async function Reconnected(overrides: Options): Promise<Options> {
  const saved = GetOptions();
  await Reconnect({ ...saved, ...overrides });
  return saved;
}

async function UntilWaitingOnLock(table: TableName): Promise<void> {
  for (let attempt = 0; attempt < COMPLETES_WITHIN_MS / POLL_MS; attempt += 1) {
    if ((await WaitingAlters(table)).length > 0) {
      return;
    }
    await delay(POLL_MS);
  }
  expect.fail("the ALTER never waited on the table's lock");
}

async function StreamingStatements(table: TableName): Promise<number> {
  const sessions = await StreamingSessions(table);
  return sessions.length;
}

/** The server aborts a statement when its socket closes, a moment after the client destroyed it. */
async function UntilNoneStreaming(table: TableName): Promise<void> {
  for (let attempt = 0; attempt < COMPLETES_WITHIN_MS / POLL_MS; attempt += 1) {
    if ((await StreamingStatements(table)) === 0) {
      return;
    }
    await delay(POLL_MS);
  }
  expect.fail("the server still streams a statement nothing reads");
}

/** Ends, server-side, the connection that streams the table's rows to a cursor. */
async function KillStreaming(table: TableName): Promise<void> {
  const sessions = await StreamingSessions(table);
  expect(sessions, "one connection streams the table").to.have.length(1);
  await Run(EndSession(sessions[0]));
}

/** Reads on until a read answers no row, and says how that read ended, or `pending` after `ms`. */
async function Ending(cursor: AsyncIterator<Item>, ms: number) {
  const read = async () => {
    for (;;) {
      if ((await cursor.next()).done) {
        return "done";
      }
    }
  };
  const ending = read().catch((err: unknown) => `rejected: ${String(err)}`);
  return (await SettlesWithin(ending, ms)) ? ending : "pending";
}

describe("a cursor over a large result", function () {
  this.timeout(180_000);
  const schemaId = "cursors_memory";
  const ROWS = 100_000;
  const PADDING = 400;
  let restore: Options;
  let table: ItemsTable;

  before(async () => {
    restore = await Reconnected({
      cursorBatchSize: BATCH,
      cursorIdleTimeoutMs: STALL_MS * 30,
    });
    table = (await Seeded(schemaId, ROWS, PADDING)).instance().table("items");
  });

  after(async () => {
    Schemas.unregister(schemaId);
    await Reconnect(restore);
  });

  it("holds about one batch of it while 100000 rows are iterated, not the result", async function () {
    if (OnSqlite() && IsInMemory()) {
      this.skip();
    }
    const base = Retained();
    let peak = 0;
    let seen = 0;
    for await (const row of table) {
      expect(row.n).to.equal(seen);
      seen += 1;
      if (seen === 1 || seen === ROWS / 2) {
        await delay(STALL_MS);
        peak = Math.max(peak, Retained() - base);
      } else if (seen % SAMPLE_EVERY === 0) {
        peak = Math.max(peak, Retained() - base);
      }
    }
    expect(seen).to.equal(ROWS);
    console.log(
      `      retained at most ${(peak / MEGABYTE).toFixed(1)} MB over ${ROWS} rows of ${PADDING + 40} bytes`,
    );
    expect(peak).to.be.lessThan(8 * MEGABYTE);
    expect(CountOpenCursors()).to.equal(0);
  });

  it("is told apart from reading the result whole, which holds all of it", async () => {
    const base = Retained();
    const everything = await table.run();
    const held = Retained() - base;
    console.log(
      `      reading the result whole retains ${(held / MEGABYTE).toFixed(1)} MB`,
    );
    expect(everything).to.have.length(ROWS);
    expect(held).to.be.greaterThan(24 * MEGABYTE);
  });
});

describe("a DDL statement on a table with an open cursor", function () {
  this.timeout(180_000);
  let restore: Options;

  before(async function () {
    if (OnSqlite()) {
      this.skip();
    }
    restore = await Reconnected({
      cursorBatchSize: BATCH,
      cursorIdleTimeoutMs: IDLE_MS,
    });
  });

  after(async () => {
    if (!OnSqlite()) {
      await Reconnect(restore);
    }
  });

  it("waits while the cursor is open, and completes once the cursor is closed", async () => {
    const schemaId = "cursors_ddl_closed";
    const physical = PhysicalName(schemaId, "items");
    const items = (await SeededPastHostSocketBuffers(schemaId))
      .instance()
      .table("items");
    const cursor = items[Symbol.asyncIterator]();
    expect((await cursor.next()).done).to.equal(false);
    const connection = await AcquireConnection();
    const altering = connection.apply(
      sql`ALTER TABLE ${StoredTable(schemaId, "items")} ADD ${OnSqlServer() ? sql`` : sql`COLUMN `}added INT`,
    );
    await UntilWaitingOnLock(physical);
    expect(
      await StreamingStatements(physical),
      "the cursor's statement holds the table",
    ).to.equal(1);
    await cursor.return?.();
    expect(CountOpenCursors(), "the close gave its connection back").to.equal(
      0,
    );
    await altering;
    connection.release();
    expect(await NamesOn(physical, "columns")).to.include("added");
    Schemas.unregister(schemaId);
  });

  it("waits while the cursor is open, and completes once the idle reclaim ends it", async () => {
    const schemaId = "cursors_ddl_reclaimed";
    const physical = PhysicalName(schemaId, "items");
    const items = (await SeededPastHostSocketBuffers(schemaId))
      .instance()
      .table("items");
    const cursor = items[Symbol.asyncIterator]();
    const started = Date.now();
    expect((await cursor.next()).done).to.equal(false);
    const altered: SchemaDefinition = {
      items: {
        fields: { n: "number", pad: "string", added: "number" },
        indexes: {},
      },
    };
    const registering = Schemas.register(schemaId, altered);
    await UntilWaitingOnLock(physical);
    expect(
      await StreamingStatements(physical),
      "the cursor's statement holds the table",
    ).to.equal(1);
    await registering;
    expect(
      Date.now() - started,
      "the reclaim waited for cursorIdleTimeoutMs",
    ).to.be.at.least(IDLE_MS - TIMER_ROUNDING_MS);
    expect(await NamesOn(physical, "columns")).to.include("added");
    expect(await Ending(cursor, COMPLETES_WITHIN_MS)).to.match(
      /^rejected: .*cursorIdleTimeoutMs/,
    );
    Schemas.unregister(schemaId);
  });
});

describe("a cursor whose statement the server still streams", function () {
  this.timeout(180_000);
  const schemaId = "cursors_streaming";
  let items: ItemsTable;

  before(async () => {
    items = (await SeededPastHostSocketBuffers(schemaId))
      .instance()
      .table("items");
  });

  after(() => {
    Schemas.unregister(schemaId);
  });

  describe("the cap on open cursors", () => {
    let restore: Options | undefined;

    before(async function () {
      if (IsInMemory()) {
        this.skip();
      }
      restore = await Reconnected({
        maxOpenCursors: 2,
        cursorBatchSize: BATCH,
      });
    });

    after(async () => {
      if (restore) {
        await Reconnect(restore);
      }
    });

    it("refuses the cursor past maxOpenCursors, naming the setting, and serves the others", async () => {
      const first = items[Symbol.asyncIterator]();
      const second = items[Symbol.asyncIterator]();
      const third = items[Symbol.asyncIterator]();
      expect((await first.next()).done).to.equal(false);
      expect((await second.next()).done).to.equal(false);
      let refusal = "";
      try {
        await third.next();
      } catch (err) {
        refusal = String(err);
      }
      expect(refusal).to.contain("maxOpenCursors");
      expect(CountOpenCursors()).to.equal(2);
      expect(
        await StreamingStatements(PhysicalName(schemaId, "items")),
      ).to.equal(2);
      expect((await first.next()).done).to.equal(false);
      await first.return?.();
      const later = items[Symbol.asyncIterator]();
      expect((await later.next()).done).to.equal(false);
      await later.return?.();
      await second.return?.();
      await third.return?.();
      expect(CountOpenCursors()).to.equal(0);
    });

    it("leaves the pool free for ordinary statements while the cap is reached", async () => {
      const first = items[Symbol.asyncIterator]();
      const second = items[Symbol.asyncIterator]();
      await first.next();
      await second.next();
      const rows = await Read(sql`SELECT 1 AS one`);
      expect(rows).to.have.length(1);
      await first.return?.();
      await second.return?.();
    });
  });

  describe("a cursor whose connection the server ends", () => {
    let restore: Options;

    before(async function () {
      if (OnSqlite()) {
        this.skip();
      }
      restore = await Reconnected({
        maxOpenCursors: 1,
        cursorBatchSize: BATCH,
      });
      await UntilNoneStreaming(PhysicalName(schemaId, "items"));
    });

    after(async () => {
      if (!OnSqlite()) {
        await Reconnect(restore);
      }
    });

    it("rejects the read that meets the lost connection, and frees its place under the cap", async () => {
      const cursor = items[Symbol.asyncIterator]();
      for (let row = 0; row < 10; row += 1) {
        expect((await cursor.next()).done).to.equal(false);
      }
      await KillStreaming(PhysicalName(schemaId, "items"));
      expect(await Ending(cursor, COMPLETES_WITHIN_MS)).to.match(/^rejected: /);
      await cursor.return?.();
      expect(CountOpenCursors()).to.equal(0);
      for await (const row of items) {
        expect(row.n).to.equal(0);
        break;
      }
    });
  });
});

describe("a cursor first read while the module disconnects", function () {
  this.timeout(30_000);
  const schemaId = "cursors_disconnect";

  it("ends rather than hold a connection the disconnect would wait for", async () => {
    const items = (await Seeded(schemaId, 3, 1)).instance().table("items");
    const cursor = items[Symbol.asyncIterator]();
    let first: IteratorResult<Item> | undefined;
    const withdraw = RegisterBeforeDisconnect(async () => {
      await delay(POLL_MS);
      first = await cursor.next();
      await cursor.return?.();
    });
    try {
      await Reconnect(GetOptions());
    } finally {
      withdraw();
      Schemas.unregister(schemaId);
    }
    expect(first).to.have.property("done", true);
  });

  it("ends as a change feed too, rather than poll a pool that has ended", async () => {
    const feedSchemaId = "feeds_disconnect";
    const items = (await Seeded(feedSchemaId, 3, 1)).instance().table("items");
    const feed = items.changes()[Symbol.asyncIterator]();
    let first: Promise<IteratorResult<unknown>> | undefined;
    const withdraw = RegisterBeforeDisconnect(async () => {
      await delay(POLL_MS);
      first = feed.next();
      await delay(POLL_MS);
    });
    try {
      await Reconnect(GetOptions());
      const read = first ?? expect.fail("the disconnect reads the feed");
      expect(await SettlesWithin(read, COMPLETES_WITHIN_MS)).to.equal(true);
      expect(await read).to.have.property("done", true);
    } finally {
      withdraw();
      await feed.return?.();
      Schemas.unregister(feedSchemaId);
    }
  });
});

describe("leaving a for-await early", function () {
  this.timeout(120_000);
  const schemaId = "cursors_return";
  let restore: Options;
  let items: ItemsTable;

  before(async () => {
    restore = await Reconnected({
      maxOpenCursors: 1,
      pool: PoolOf(2),
    });
    items = (await SeededPastHostSocketBuffers(schemaId))
      .instance()
      .table("items");
  });

  after(async () => {
    Schemas.unregister(schemaId);
    await Reconnect(restore);
  });

  it("releases the connection, so the next cursor opens and the statement is gone from the server", async () => {
    const physical = PhysicalName(schemaId, "items");
    for (let round = 0; round < 5; round += 1) {
      for await (const row of items) {
        expect(row.n).to.equal(0);
        expect(
          await StreamingStatements(physical),
          "the statement is still streaming while the loop holds the cursor",
        ).to.be.at.least(1);
        break;
      }
      expect(CountOpenCursors()).to.equal(0);
    }
    await UntilNoneStreaming(physical);
  });

  it("releases the connection when the loop body throws", async () => {
    let failure = "";
    try {
      for await (const row of items) {
        throw new Error(`stopped at ${row.n}`);
      }
    } catch (err) {
      failure = String(err);
    }
    expect(failure).to.contain("stopped at 0");
    expect(CountOpenCursors()).to.equal(0);
    for await (const row of items) {
      expect(row.n).to.equal(0);
      break;
    }
  });
});
