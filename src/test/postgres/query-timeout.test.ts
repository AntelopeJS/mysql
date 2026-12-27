import { expect } from "chai";

import { GetOptions } from "../../config";
import type { Driver } from "../../driver";
import { sql } from "../../statement";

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
      const options = GetOptions();
      const { family } = options;
      const client = await family.load();
      const driver = await client.Open(
        { ...options, pool: { max: 1, query_timeout: 500 } },
        family.name,
      );
      try {
        const refusal: unknown = await read(driver, SLOW).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(String(refusal)).to.contain("timeout");
        const held = await driver.acquire();
        const [row] = await held.read(QUICK);
        held.release();
        expect(Number(row.get("one"))).to.equal(1);
      } finally {
        await driver.end();
      }
    });
  }
});
