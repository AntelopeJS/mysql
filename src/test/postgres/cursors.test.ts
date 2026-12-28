import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseError } from "pg";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions, type Options } from "../../config";
import { CountOpenCursors } from "../../implementations/database/cursors";
import { Schemas } from "../../implementations/database/schema";
import { param, type Sql, sql } from "../../statement";
import { Reconnect } from "../tables";
import { Relay } from "../unit/probe-fixture";
import { WithOneConnection } from "./one-connection";

const SCHEMA_ID = "cursors_past_pool";
const CONNECTIONS = 3;
const ROWS = ["a", "b", "c"].map((_id) => ({ _id }));
/** Longer than a read of three rows takes, so a read still pending then is waiting for a connection. */
const WAITING_MS = 300;
const DIVISION_BY_ZERO = "22012";

describe("cursors that take every connection of the pool", function () {
  this.timeout(30_000);
  const schema = new Schema<{ items: { _id: string } }>(SCHEMA_ID, {
    items: { fields: {}, indexes: {} },
  });
  const items = schema.instance().table("items");
  let restore: Options;

  before(async () => {
    await items.insert(ROWS).run();
    restore = GetOptions();
    await Reconnect({
      ...restore,
      pool: { max: CONNECTIONS },
      cursorBatchSize: 1,
    });
  });

  after(async () => {
    Schemas.unregister(SCHEMA_ID);
    await Reconnect(restore);
  });

  it("leave the next one waiting until one ends, and none is refused", async () => {
    const open = Array.from({ length: CONNECTIONS }, () =>
      items[Symbol.asyncIterator](),
    );
    const firsts = await Promise.all(open.map((cursor) => cursor.next()));
    expect(firsts.map((read) => read.done)).to.deep.equal([
      false,
      false,
      false,
    ]);
    const next = items[Symbol.asyncIterator]();
    const read = next.next();
    expect(await Promise.race([read, delay(WAITING_MS, "waiting")])).to.equal(
      "waiting",
    );
    await open[0].return?.();
    expect((await read).done).to.equal(false);
    await Promise.all([next, ...open].map((cursor) => cursor.return?.()));
    expect(CountOpenCursors()).to.equal(0);
  });
});

/** The numbers from 1 to `last`. */
function UpTo(last: number): Sql {
  return sql`SELECT n FROM generate_series(1, ${param(last)}::int) AS n`;
}

describe("a cursor over the wire", () => {
  it("costs two round trips where its first batch is its last", async () => {
    const url = new URL(GetOptions().url);
    let trips = 0;
    let isAnswered = true;
    const relay = await Relay(url.hostname, Number(url.port || 5432), {
      stall: (_chunk, fromClient) => {
        trips += fromClient && isAnswered ? 1 : 0;
        isAnswered = !fromClient;
        return false;
      },
    });
    url.host = `127.0.0.1:${relay.port}`;
    try {
      await WithOneConnection({ url: url.toString() }, async (driver) => {
        const connection = await driver.acquire();
        trips = 0;
        const cursor = await connection.stream(UpTo(3), 4);
        const rows = await cursor.next(4);
        await cursor.close();
        expect({ rows: rows.length, trips }).to.deep.equal({
          rows: 3,
          trips: 2,
        });
      });
    } finally {
      await relay.close();
    }
  });

  it("answers as many rows as each read asks for, whatever it was opened with", () =>
    WithOneConnection({}, async (driver) => {
      const connection = await driver.acquire();
      const cursor = await connection.stream(UpTo(10), 4);
      const batches: number[][] = [];
      for (const count of [3, 4, 5]) {
        const rows = await cursor.next(count);
        batches.push(rows.map((row) => Number(row.get("n"))));
      }
      await cursor.close();
      expect(batches).to.deep.equal([
        [1, 2, 3],
        [4, 5, 6, 7],
        [8, 9, 10],
      ]);
    }));

  it("fails with the server's error and the module's stack where its first batch does, and ends its transaction", () =>
    WithOneConnection({}, async (driver) => {
      const connection = await driver.acquire();
      const refusal: unknown = await connection
        .stream(sql`SELECT 1 / (n - 2) AS n FROM (${UpTo(3)}) AS numbers`, 4)
        .then(
          (cursor) => cursor.close(),
          (error: unknown) => error,
        );
      expect(refusal).to.be.instanceOf(DatabaseError);
      expect(refusal).to.include({ code: DIVISION_BY_ZERO });
      expect(refusal).to.have.property("stack").that.contains("OpenRowStream");
      const next = await driver.acquire();
      const [row] = await next
        .read(sql`SELECT 1 AS one`)
        .finally(() => next.release());
      expect(Number(row.get("one"))).to.equal(1);
    }));
});
