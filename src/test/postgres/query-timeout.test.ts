import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";

import { GetOptions } from "../../config";
import { AcquireConnection } from "../../connection";
import type { Driver } from "../../driver";
import { ident, sql } from "../../statement";
import { Run } from "../tables";
import { WithOneConnection } from "./one-connection";

const TIMEOUT_MS = 500;
const LOCKED_MS = 300;
const SLOW = sql`SELECT pg_sleep(3)::text AS slept`;
const QUICK = sql`SELECT 1 AS one`;

async function ReadHeld(driver: Driver, statement: typeof SLOW) {
  const held = await driver.acquire();
  try {
    return await held.read(statement);
  } finally {
    held.release();
  }
}

const WAYS = [
  { way: "a held connection", read: ReadHeld },
  {
    way: "a statement of its own",
    read: async (driver: Driver, statement: typeof SLOW) =>
      driver.idle?.()?.read(statement),
  },
];

describe("a statement that pool.query_timeout gives up on", function () {
  this.timeout(30_000);

  for (const { way, read } of WAYS) {
    it(`holds up no later one, over ${way}`, async () => {
      const pool = { query_timeout: TIMEOUT_MS };
      await WithOneConnection({ pool }, async (driver) => {
        const refusal: unknown = await read(driver, SLOW).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(String(refusal)).to.contain("timeout");
        const [row] = await ReadHeld(driver, QUICK);
        expect(Number(row.get("one"))).to.equal(1);
      });
    });
  }
});

describe("a cursor under the query_timeout of the URL", () => {
  const table = ident("query_timeout_locked");

  before(() => Run(sql`CREATE TABLE ${table} (n int)`));

  after(() => Run(sql`DROP TABLE ${table}`));

  it("may wait for a lock and then for its first batch, each for less than the timeout", async () => {
    const url = new URL(GetOptions().url);
    url.searchParams.set("query_timeout", String(TIMEOUT_MS));
    const holder = await AcquireConnection();
    try {
      await holder.begin("session");
      await holder.apply(sql`LOCK TABLE ${table}`);
      await WithOneConnection({ url: url.toString() }, async (driver) => {
        const reader = await driver.acquire();
        const opening = reader.stream(
          sql`SELECT pg_sleep(0.3)::text AS slept, (SELECT count(*) FROM ${table}) AS n`,
          2,
        );
        const [cursor] = await Promise.all([
          opening,
          delay(LOCKED_MS).then(() => holder.rollback()),
        ]);
        try {
          expect(await cursor.next(2)).to.have.length(1);
        } finally {
          await cursor.close();
        }
      });
    } finally {
      holder.release();
    }
  });
});
