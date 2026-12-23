import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { int, sql } from "../../statement";
import { AcquireConnection } from "../../connection";
import { WaitForIndexes } from "../../implementations/database/schema";
import { Padded } from "../native-sql";
import { Analyze, Numbers, Run, StoredTable } from "../tables";
import { Pause } from "../watch";

interface Item {
  _id: string;
  n?: number;
  g?: number;
}

const SCHEMA_ID = "write-turns";
const WRITERS = 20;
const ROWS = 1000;

/** Long enough for a delete to reach the last row of the table. */
const LOCK_REACHED_MS = 100;

const turns = new Schema<{ items: Item }>(SCHEMA_ID, {
  items: { fields: { n: "number", g: "number" }, indexes: { n: {} } },
});
const items = () => turns.instance().table("items");

/** Adds one to `g` in every row, reached from the first for writer `i` and from the last for the next. */
function Incremented(i: number): Promise<number> {
  return items()
    .orderBy("n", i % 2 === 0 ? "asc" : "desc")
    .slice(0, ROWS)
    .update((row) => ({ g: row.key("g").default(0).add(1) }))
    .run();
}

describe("writers that reach the rows of a table in opposite orders", function () {
  this.timeout(60_000);

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await Run(sql`ALTER SYSTEM SET deadlock_timeout = '10min'`);
    await Run(sql`SELECT pg_reload_conf()`);
  });

  after(async () => {
    await Run(sql`ALTER SYSTEM RESET deadlock_timeout`);
    await Run(sql`SELECT pg_reload_conf()`);
  });

  beforeEach(async () => {
    const table = StoredTable(SCHEMA_ID, "items");
    await Run(sql`DELETE FROM ${table}`);
    await Run(
      sql`INSERT INTO ${table} (_id, _instance, n) SELECT ${Padded(sql`n`, 4)}, '', n FROM ${Numbers(4)} AS numbers WHERE n < ${int(ROWS)}`,
    );
    await Analyze(SCHEMA_ID);
  });

  it("all update them with no deadlock for the server to end", async () => {
    await Promise.all(
      Array.from({ length: WRITERS }, (_, i) => Incremented(i)),
    );
    const written = await items()
      .filter((row) => row.key("g").eq(WRITERS))
      .count()
      .run();
    expect(written).to.equal(ROWS);
  });

  it("all upsert them with no deadlock for the server to end", async () => {
    const documents = Array.from({ length: ROWS }, (_, n) => ({
      _id: String(n).padStart(4, "0"),
      g: 0,
    }));
    await Promise.all(
      Array.from({ length: WRITERS }, (_, i) =>
        items()
          .insert(i % 2 === 0 ? documents : [...documents].reverse(), {
            conflict: "update",
          })
          .run(),
      ),
    );
    const written = await items()
      .filter((row) => row.key("g").eq(0))
      .count()
      .run();
    expect(written).to.equal(ROWS);
  });

  it("give a row back to a transaction they wait for, in a delete", async () => {
    const table = StoredTable(SCHEMA_ID, "items");
    const other = await AcquireConnection();
    try {
      await Run(sql`BEGIN`, other);
      await Run(
        sql`UPDATE ${table} SET g = 0 WHERE n = ${int(ROWS - 1)}`,
        other,
      );
      const deleted = items().delete().run();
      await Pause(LOCK_REACHED_MS);
      await Run(sql`UPDATE ${table} SET g = 0 WHERE n = 0`, other);
      await Run(sql`COMMIT`, other);
      expect(await deleted).to.equal(ROWS);
    } finally {
      other.release();
    }
  });
});
