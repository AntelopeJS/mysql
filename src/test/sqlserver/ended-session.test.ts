import { expect } from "chai";

import { GetOptions, type Options } from "../../config";
import { AcquireConnection, Read } from "../../connection";
import { sql } from "../../statement";
import { EndSession, PoolOf } from "../native-sql";
import { Reconnect, Run } from "../tables";

const POOL = 2;

describe("a session SQL Server ends while its statement runs", function () {
  this.timeout(30_000);
  let restore: Options;

  before(async () => {
    restore = GetOptions();
    await Reconnect({ ...restore, pool: PoolOf(POOL) });
  });

  after(() => Reconnect(restore));

  it("fails that statement alone, and leaves the pool no connection whose socket is about to close", async () => {
    const held = await AcquireConnection();
    const failed = held.apply(sql`WAITFOR DELAY '00:00:20'`).then(
      () => "answered",
      (err: unknown) => String(err),
    );
    await Run(EndSession(held.id));
    expect(await failed).to.contain("kill state");
    held.release();
    const answers = await Promise.all(
      Array.from({ length: POOL }, () => Read(sql`SELECT 1 AS one`)),
    );
    expect(answers.map(([row]) => row.get("one"))).to.deep.equal([1, 1]);
  });
});
