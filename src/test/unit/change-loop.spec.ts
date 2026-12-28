import { setTimeout as pause } from "node:timers/promises";
import { expect } from "chai";

import { OnDriver, type Row } from "../../connection";
import {
  NudgeChanges,
  SubscribeToChanges,
} from "../../implementations/database/change-loop";
import type { Sql } from "../../statement";
import { Bind } from "../bind";
import { FakeDriver, ReadingConnection } from "./fake-driver";
import { WhileConfigured } from "./feeds-fixture";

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

/** Has the clock look at once, and gives the look time to end. */
async function Look(): Promise<void> {
  NudgeChanges();
  await pause(5);
}

/** How often a feed was woken by each of three looks after a write, the first of which fails. */
async function WakesAfterFailure(log: Log): Promise<number[]> {
  const counts: number[] = [];
  let wakes = 0;
  const stop = await SubscribeToChanges(ITEMS, () => {
    wakes += 1;
  });
  try {
    await Look();
    log.frontier = 2;
    log.failsNext = true;
    for (let look = 0; look < 3; look += 1) {
      wakes = 0;
      await Look();
      counts.push(wakes);
    }
  } finally {
    stop();
  }
  return counts;
}

describe("the change clock", () => {
  it("wakes a feed at the look after one that could not read which tables changed", async () => {
    const log = new Log();
    const connection = ReadingConnection((statement) => log.read(statement));
    const driver = FakeDriver(() => Promise.resolve(connection));
    const wakes = await WhileConfigured(() =>
      OnDriver(driver, () => WakesAfterFailure(log)),
    );
    expect(wakes).to.deep.equal([0, 1, 0]);
  });
});
