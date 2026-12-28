import { setTimeout as pause } from "node:timers/promises";
import { expect } from "chai";

import type { Driver } from "../../driver";
import { InstancePools, type PoolBounds } from "../../instance-pools";
import { postgres } from "../../dialect/postgres";

/** The pools one spec opens, and how many are open at each moment. */
class Server {
  public readonly opened: string[] = [];
  public open = 0;
  public most = 0;
  public readonly ended: string[] = [];

  public pools(bounds: PoolBounds): InstancePools {
    return new InstancePools(bounds, (database) => this.connect(database));
  }

  private async connect(database: string): Promise<Driver> {
    this.opened.push(database);
    this.open += 1;
    this.most = Math.max(this.most, this.open);
    await pause(1);
    if (database === "missing") {
      this.open -= 1;
      throw new Error("database 'missing' does not exist");
    }
    return {
      dialect: postgres,
      poolAdvice: "",
      acquire: () => Promise.reject(new Error("no spec takes a connection")),
      end: async () => {
        this.ended.push(database);
        await pause(1);
        this.open -= 1;
      },
    };
  }
}

const LONG_IDLE_MS = 60_000;

async function Refusal(work: Promise<unknown>): Promise<string> {
  return work.then(
    () => expect.fail("the lease was expected to be refused"),
    (err: unknown) => (err instanceof Error ? err.message : String(err)),
  );
}

describe("instance pools", () => {
  it("shares one pool among the statements of a database", async () => {
    const server = new Server();
    const pools = server.pools({ maxOpenPools: 2, poolIdleMs: LONG_IDLE_MS });
    const leases = await Promise.all([pools.lease("a"), pools.lease("a")]);
    expect(server.opened).to.deep.equal(["a"]);
    for (const lease of leases) lease.release();
    await pools.end();
    expect(server.open).to.equal(0);
  });

  it("never holds more pools than allowed, and serves everyone who waits", async () => {
    const server = new Server();
    const pools = server.pools({ maxOpenPools: 2, poolIdleMs: LONG_IDLE_MS });
    const served = await Promise.all(
      Array.from({ length: 24 }, async (_, index) => {
        const lease = await pools.lease(`tenant-${index % 6}`);
        await pause(index % 3);
        lease.release();
        return index;
      }),
    );
    expect(served).to.have.length(24);
    expect(server.most).to.equal(2);
    await pools.end();
    expect(server.open).to.equal(0);
  });

  it("closes the pool idle longest to make room, and none in use", async () => {
    const server = new Server();
    const pools = server.pools({ maxOpenPools: 3, poolIdleMs: LONG_IDLE_MS });
    const kept = await pools.lease("kept");
    (await pools.lease("older")).release();
    await pause(3);
    (await pools.lease("newer")).release();
    (await pools.lease("next")).release();
    (await pools.lease("newer")).release();
    expect(server.opened).to.deep.equal(["kept", "older", "newer", "next"]);
    kept.release();
    await pools.end();
  });

  it("refuses a database once every pool stayed in use for as long as it may wait", async () => {
    const server = new Server();
    const pools = server.pools({
      maxOpenPools: 1,
      poolIdleMs: LONG_IDLE_MS,
      longestWaitMs: 20,
    });
    const held = await pools.lease("held");
    expect(await Refusal(pools.lease("other"))).to.contain("maxOpenPools");
    expect(server.opened).to.deep.equal(["held"]);
    held.release();
    held.release();
    (await pools.lease("other")).release();
    expect(server.most).to.equal(1);
    await pools.end();
  });

  it("closes a pool once nothing used it for poolIdleMs, and opens it again when asked", async () => {
    const server = new Server();
    const pools = server.pools({ maxOpenPools: 2, poolIdleMs: 20 });
    const lease = await pools.lease("a");
    await pause(40);
    expect(server.open).to.equal(1);
    lease.release();
    await pause(40);
    expect(server.open).to.equal(0);
    (await pools.lease("a")).release();
    expect(server.opened).to.deep.equal(["a", "a"]);
    await pools.end();
  });

  it("forgets a database that did not open, for whoever waits and whoever asks next", async () => {
    const server = new Server();
    const pools = server.pools({ maxOpenPools: 1, poolIdleMs: LONG_IDLE_MS });
    const refused = Refusal(pools.lease("missing"));
    const waiting = pools.lease("a");
    expect(await refused).to.contain("does not exist");
    (await waiting).release();
    expect(await Refusal(pools.lease("missing"))).to.contain("does not exist");
    await pools.end();
  });

  it("ends a pool once where the pools end while it closes to make room", async () => {
    const server = new Server();
    const pools = server.pools({ maxOpenPools: 1, poolIdleMs: LONG_IDLE_MS });
    (await pools.lease("a")).release();
    const waiting = Refusal(pools.lease("b"));
    await pools.end();
    expect(server.open).to.equal(0);
    expect(server.ended).to.deep.equal(["a"]);
    expect(await waiting).to.contain("disconnected");
  });

  it("refuses whoever waits once the pools end", async () => {
    const pools = new Server().pools({
      maxOpenPools: 1,
      poolIdleMs: LONG_IDLE_MS,
    });
    const held = await pools.lease("held");
    const waiting = Refusal(pools.lease("other"));
    await pools.end();
    expect(await waiting).to.contain("disconnected");
    held.release();
  });
});
