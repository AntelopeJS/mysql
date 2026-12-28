import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import { Schema } from "@antelopejs/interface-database/schema";

import { Schemas, WaitForIndexes } from "../../implementations/database/schema";
import {
  AlteringPolls,
  BARE,
  Fresh,
  HoldTable,
  IndexNames,
  type Item,
  LATER_PASS_MS,
  NEXT_ATTEMPT_MS,
  Release,
  UNIQUE_PRICE,
} from "./locked-unique-index-fixture";
import { ShortenLockWaits } from "../lock-waits";

const REPLACED_ID = "locked_unique_replaced";

describe("a unique index a long transaction holds off, as its schema's registration changes", function () {
  this.timeout(180_000);

  ShortenLockWaits();

  after(() => {
    Schemas.unregister(REPLACED_ID);
  });

  it("stops retrying an index a later registration no longer declares", async () => {
    await Fresh(REPLACED_ID);
    const held = await HoldTable(REPLACED_ID);
    await Schemas.register(REPLACED_ID, UNIQUE_PRICE);
    const replaced = new Schema<{ items: Item }>(REPLACED_ID, UNIQUE_PRICE);
    const refused = await replaced
      .instance()
      .table("items")
      .insert({ _id: "held", price: 5 })
      .run()
      .then(
        () => "stored",
        (err: unknown) => err,
      );
    expect(refused, "the first pass left the index unbuilt").to.be.instanceOf(
      Error,
    );
    await Schemas.register(REPLACED_ID, BARE);
    await WaitForIndexes(REPLACED_ID);
    const polls = await AlteringPolls(REPLACED_ID, LATER_PASS_MS);
    await Release(held);
    await delay(NEXT_ATTEMPT_MS);
    expect(polls, "the earlier registration's passes end").to.equal(0);
    expect(await IndexNames(REPLACED_ID)).to.deep.equal([]);
  });
});
