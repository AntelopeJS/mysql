import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import { Schema } from "@antelopejs/interface-database/schema";
import type { SchemaDefinition } from "@antelopejs/interface-database/schema";

import { type Sql, param, sql } from "../statement";
import {
  AcquireConnection,
  GetDialect,
  Write,
  type HeldConnection,
} from "../connection";
import { GetOptions, type Options } from "../config";
import { Schemas } from "../implementations/database/schema";
import {
  NativeSql,
  OnMysql,
  OnSqlServer,
  OnSqlite,
  Padded,
  PoolOf,
} from "./native-sql";
import { Numbers, ReadOn, Reconnect, Run, StoredTable } from "./tables";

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

const SCHEMA_ID = "cursors_timeout";
const ROWS = 20_000;
const PADDING = 1000;
const BATCH = 100;
const CAP_MS = 500;
const SLOW_READER_MS = 1500;
const CONNECTIONS = 2;
const SLOW_WRITE_SECONDS = 1;

async function Seeded(): Promise<Schema<Tables>> {
  const schema = new Schema<Tables>(SCHEMA_ID, DEFINITION);
  await schema.instance().table("items").get("absent").run();
  const places = String(ROWS).length;
  await Run(
    sql`INSERT INTO ${StoredTable(SCHEMA_ID, "items")} (_id, _instance, n, pad, _extra) SELECT ${Padded(sql`n`, places)}, '', n, ${NativeSql().repeated("x", PADDING)}, '{}' FROM ${Numbers(places)} AS numbers WHERE n < ${param(ROWS)}`,
  );
  return schema;
}

/** The cap in milliseconds, as each engine's session holds it. */
function ReadCap(): Sql {
  switch (GetDialect().id) {
    case "mysql":
      return sql`SELECT @@SESSION.max_execution_time AS cap`;
    case "mariadb":
      return sql`SELECT @@SESSION.max_statement_time * 1000 AS cap`;
    default:
      return sql`SELECT setting AS cap FROM pg_settings WHERE name = 'statement_timeout'`;
  }
}

async function Cap(connection?: HeldConnection) {
  const [row] = await ReadOn(ReadCap(), connection);
  return Number(row.get("cap"));
}

describe("a cursor under statementTimeoutMs", function () {
  this.timeout(120_000);
  let restore: Options;
  let items: ReturnType<ReturnType<Schema<Tables>["instance"]>["table"]>;

  before(async function () {
    if (OnSqlite()) {
      this.skip();
    }
    restore = GetOptions();
    items = (await Seeded()).instance().table("items");
    await Reconnect({
      ...restore,
      statementTimeoutMs: CAP_MS,
      cursorBatchSize: BATCH,
      maxOpenCursors: 1,
      pool: PoolOf(CONNECTIONS),
    });
  });

  after(async () => {
    if (OnSqlite()) {
      return;
    }
    Schemas.unregister(SCHEMA_ID);
    await Reconnect(restore);
  });

  it("reads every row though its reader takes longer than the cap between batches", async () => {
    const cursor = items[Symbol.asyncIterator]();
    expect((await cursor.next()).done).to.equal(false);
    await delay(SLOW_READER_MS);
    let rows = 1;
    for (
      let next = await cursor.next();
      !next.done;
      next = await cursor.next()
    ) {
      rows += 1;
    }
    expect(rows).to.equal(ROWS);
  });

  it("gives its connection back to the pool with the cap restored", async function () {
    if (OnSqlServer()) {
      this.skip();
    }
    const held = await Promise.all(
      Array.from({ length: CONNECTIONS }, () => AcquireConnection()),
    );
    const caps = await Promise.all(held.map((connection) => Cap(connection)));
    for (const connection of held) {
      connection.release();
    }
    expect(caps).to.deep.equal(Array(CONNECTIONS).fill(CAP_MS));
  });

  it("keeps the cap on a pooled read", async function () {
    if (OnSqlServer()) {
      this.skip();
    }
    expect(await Cap()).to.equal(CAP_MS);
  });

  it("lets a write run past the cap, which bounds reads alone, through the module and through convergence", async function () {
    if (!OnMysql()) {
      this.skip();
    }
    const table = StoredTable(SCHEMA_ID, "items");
    const slow = sql`SLEEP(${param(SLOW_WRITE_SECONDS)})`;
    const update = sql`UPDATE ${table} SET n = n + ${slow} ORDER BY _id LIMIT 1`;
    expect(await Write(update)).to.equal(1);
    await Run(update);
  });

  it("lets a table lock wait past the cap for a lock another session holds", async function () {
    if (!OnMysql()) {
      this.skip();
    }
    const table = StoredTable(SCHEMA_ID, "items");
    const holder = await AcquireConnection();
    const waiter = await AcquireConnection();
    try {
      await Run(sql`LOCK TABLES ${table} READ`, holder);
      const locking = Run(sql`LOCK TABLES ${table} WRITE`, waiter).then(
        () => "locked",
        (err: unknown) => `failed: ${String(err)}`,
      );
      await delay(CAP_MS * 2);
      await Run(sql`UNLOCK TABLES`, holder);
      expect(await locking).to.equal("locked");
      await Run(sql`UNLOCK TABLES`, waiter);
    } finally {
      holder.release();
      waiter.release();
    }
  });
});
