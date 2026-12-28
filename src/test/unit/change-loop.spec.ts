import { setImmediate } from "node:timers/promises";
import { expect } from "chai";

import { OnDriver, PoolGeneration, type Row } from "../../connection";
import {
  NudgeChanges,
  SubscribeToChanges,
} from "../../implementations/database/change-loop";
import { LONGEST_TIMER_MS } from "../../dialect/timers";
import type { Sql } from "../../statement";
import { Bind } from "../bind";
import { FakeDriver, ReadingConnection } from "./fake-driver";
import { WithOptions } from "./spec-fixture";

const ITEMS = "app__items";

/** A log whose frontier a spec moves, and which refuses a read of its changed tables on demand. */
class Log {
  public frontier = 1;
  public failsNext = false;

  public async read(statement: Sql): Promise<Row[]> {
    if (!Bind(statement).sql.startsWith("SELECT DISTINCT")) {
      return [
        new Map([
          ["epoch", "1"],
          ["frontier", String(this.frontier)],
          ["pending", "0"],
        ]),
      ];
    }
    if (this.failsNext) {
      this.failsNext = false;
      throw new Error("the server refused the read");
    }
    return [new Map([["tbl", ITEMS]])];
  }
}

/** A server that holds `log`, and what has the clock look at it once and waits until that look has ended. */
function Served(log: Log) {
  let ended = () => {};
  const end = () => ended();
  const connection = {
    ...ReadingConnection((statement) => log.read(statement)),
    release: end,
    destroy: end,
  };
  return {
    driver: FakeDriver(() => Promise.resolve(connection)),
    look: async () => {
      const given = new Promise<void>((resolve) => {
        ended = resolve;
      });
      NudgeChanges();
      await given;
      await setImmediate();
    },
  };
}

/** How often a feed was woken by each of three looks after a write, the first of which fails. */
async function WakesAfterFailure(
  log: Log,
  look: () => Promise<void>,
): Promise<number[]> {
  const counts: number[] = [];
  let wakes = 0;
  const stop = await WithOptions(
    { changePollIntervalMs: LONGEST_TIMER_MS },
    () =>
      SubscribeToChanges(ITEMS, () => {
        wakes += 1;
      }),
  );
  try {
    await look();
    log.frontier = 2;
    log.failsNext = true;
    for (let count = 0; count < 3; count += 1) {
      wakes = 0;
      await look();
      counts.push(wakes);
    }
  } finally {
    stop();
  }
  return counts;
}

describe("the change clock, where no connected module looks at a log of its own", () => {
  before(function () {
    if (PoolGeneration() !== undefined) {
      this.skip();
    }
  });

  it("wakes a feed at the look after one that could not read which tables changed", async () => {
    const log = new Log();
    const { driver, look } = Served(log);
    const wakes = await OnDriver(driver, () => WakesAfterFailure(log, look));
    expect(wakes).to.deep.equal([0, 1, 0]);
  });
});
