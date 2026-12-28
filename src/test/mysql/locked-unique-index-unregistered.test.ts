import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import { Schema } from "@antelopejs/interface-database/schema";

import { Schemas } from "../../implementations/database/schema";
import {
  AlteringPolls,
  Fresh,
  HoldTable,
  IndexNames,
  type Item,
  NEXT_ATTEMPT_MS,
  Release,
  SETTLE_MS,
  Stored,
  UNIQUE_PRICE,
} from "./locked-unique-index-fixture";
import { ShortenLockWaits } from "../lock-waits";

const GONE_ID = "locked_unique_gone";
const EARLY_ID = "locked_unique_early";
const WAITING_ID = "locked_unique_waiting";

describe("a unique index a long transaction holds off, as its schema's registration changes", function () {
  this.timeout(180_000);

  ShortenLockWaits();

  after(() => {
    Schemas.unregister(GONE_ID);
    Schemas.unregister(EARLY_ID);
    Schemas.unregister(WAITING_ID);
  });

  it("stops trying once the schema is unregistered, and builds nothing for it", async () => {
    await Fresh(GONE_ID);
    const held = await HoldTable(GONE_ID);
    await Schemas.register(GONE_ID, UNIQUE_PRICE);
    expect(
      await AlteringPolls(GONE_ID, NEXT_ATTEMPT_MS),
      "the build waits on the transaction",
    ).to.be.above(0);
    Schemas.unregister(GONE_ID);
    await delay(SETTLE_MS);
    const polls = await AlteringPolls(GONE_ID, NEXT_ATTEMPT_MS);
    await Release(held);
    await delay(NEXT_ATTEMPT_MS);
    expect(polls, "no build runs once the schema is gone").to.equal(0);
    expect(await IndexNames(GONE_ID)).to.deep.equal([]);
  });

  it("starts no build for a registration unregistered before its tables converged", async () => {
    await Fresh(EARLY_ID);
    const held = await HoldTable(EARLY_ID);
    const registering = Schemas.register(EARLY_ID, UNIQUE_PRICE);
    Schemas.unregister(EARLY_ID);
    await registering;
    const polls = await AlteringPolls(EARLY_ID, NEXT_ATTEMPT_MS);
    await Release(held);
    await delay(NEXT_ATTEMPT_MS);
    expect(polls, "no build runs for the unregistered schema").to.equal(0);
    expect(await IndexNames(EARLY_ID)).to.deep.equal([]);
  });

  it("refuses a write waiting on the gate when the schema is unregistered", async () => {
    await Fresh(WAITING_ID);
    const held = await HoldTable(WAITING_ID);
    const waiting = new Schema<{ items: Item }>(WAITING_ID, UNIQUE_PRICE);
    const write = waiting
      .instance()
      .table("items")
      .insert({ _id: "twin", price: 1 })
      .run()
      .then(
        () => "stored",
        (err: unknown) => (err instanceof Error ? err.message : String(err)),
      );
    await delay(SETTLE_MS);
    Schemas.unregister(WAITING_ID);
    const answer = await write;
    await Release(held);
    expect(answer).to.include(
      `schema '${WAITING_ID}' was unregistered while the write waited`,
    );
    expect(await Stored(1, WAITING_ID), "the seed's key stays single").to.equal(
      1,
    );
  });
});
