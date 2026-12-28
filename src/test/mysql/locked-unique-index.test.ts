import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import { IsDuplicateKeyError } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

import { Schemas, WaitForIndexes } from "../../implementations/database/schema";
import { SettlesWithin } from "../watch";
import {
  Fresh,
  HoldTable,
  IndexNames,
  type Item,
  LATER_PASS_MS,
  Release,
  Stored,
  UNIQUE_PRICE,
} from "./locked-unique-index-fixture";
import { ShortenLockWaits } from "../lock-waits";

type TableId = "items" | "others";

const SCHEMA_ID = "locked_unique";

/**
 * Longer than the index phase's first pass takes to leave an index a lock holds off: 6 attempts that
 * each wait 1 s for the metadata lock, and 6.2 s of pauses between them.
 */
const PAST_GIVING_UP_MS = 45_000;

/** Longer than a later pass of the phase takes to start, and to build the index once nothing holds it. */
const BUILT_MS = 40_000;

/** How long a read may queue behind one `ALTER` waiting 1 s for its metadata lock. */
const READ_MS = 10_000;

const schema = new Schema<{ items: Item; others: Item }>(
  SCHEMA_ID,
  UNIQUE_PRICE,
);

/** Starts the insert at once, settled to `"stored"` or to the error it threw. */
function Inserting(tableId: TableId, item: Item): Promise<"stored" | Error> {
  return schema
    .instance()
    .table(tableId)
    .insert(item)
    .run()
    .then(
      () => "stored" as const,
      (err: unknown) => (err instanceof Error ? err : new Error(String(err))),
    );
}

describe("a unique index whose build a long transaction holds off", function () {
  this.timeout(180_000);

  ShortenLockWaits();

  after(() => {
    Schemas.unregister(SCHEMA_ID);
  });

  it("refuses inserts by name while held, then is built once the transaction ends and refuses the duplicate", async () => {
    await Fresh(SCHEMA_ID);
    const held = await HoldTable(SCHEMA_ID);
    await Schemas.register(SCHEMA_ID, UNIQUE_PRICE);
    const read = schema.instance().table("items").get("seed").run();
    expect(
      await SettlesWithin(read, READ_MS),
      "reads go on while the build waits",
    ).to.equal(true);
    const whileHeld = Inserting("items", { _id: "held", price: 7 });
    const elsewhere = Inserting("others", { _id: "free", price: 7 });
    const settled = await SettlesWithin(whileHeld, PAST_GIVING_UP_MS);
    const others = await IndexNames(SCHEMA_ID, "others");
    await delay(LATER_PASS_MS);
    const later = await Inserting("items", { _id: "later", price: 8 });
    await Release(held);
    expect(settled, "the insert is answered while the table is held").to.equal(
      true,
    );
    const refusal = await whileHeld;
    expect(refusal, "the insert is refused").to.be.instanceOf(Error);
    expect(refusal === "stored" ? "" : refusal.message).to.include(
      `unique index 'price' on '${SCHEMA_ID}.items' is not built, because a transaction holds the table`,
    );
    expect(later, "a later pass keeps the refusal").to.be.instanceOf(Error);
    expect(await elsewhere, "a table nothing holds takes writes").to.equal(
      "stored",
    );
    expect(others, "a table nothing holds gets its index").to.deep.equal([
      "price",
    ]);
    expect(
      await SettlesWithin(WaitForIndexes(SCHEMA_ID), BUILT_MS),
      "the phase builds the index once the transaction ends",
    ).to.equal(true);
    expect(await IndexNames(SCHEMA_ID)).to.deep.equal(["price"]);
    expect(await Inserting("items", { _id: "first", price: 7 })).to.equal(
      "stored",
    );
    expect(
      IsDuplicateKeyError(
        await Inserting("items", { _id: "second", price: 7 }),
      ),
      "the duplicate is refused",
    ).to.equal(true);
    expect(await Stored(7, SCHEMA_ID)).to.equal(1);
  });
});
