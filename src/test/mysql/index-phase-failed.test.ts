import { expect } from "chai";
import { IsDuplicateKeyError } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../../statement";
import { GetDialect, Read } from "../../connection";
import { LockName } from "../../implementations/database/locks";
import { SchemaKey } from "../../implementations/database/registry";
import { Schemas, WaitForIndexes } from "../../implementations/database/schema";
import {
  Fresh,
  IndexNames,
  type Item,
  Stored,
  UNIQUE_PRICE,
} from "./locked-unique-index-fixture";

/** The price of the row `Fresh` stores. */
const TAKEN_PRICE = 1;

/**
 * Has the server refuse the statement that takes the lock of a schema's index phase, as a quota that
 * ran out refuses any statement of it. Answers what ends that.
 */
async function RefuseIndexPhase(schemaId: string): Promise<() => void> {
  const dialect = GetDialect();
  const { session } = dialect;
  const before = { ...session };
  const refused = await LockName(
    { read: Read },
    dialect,
    "indexes",
    SchemaKey(schemaId),
  );
  Object.assign(session, {
    acquireLock: (name: string) =>
      name === refused
        ? sql`SELECT refused_by_the_test()`
        : before.acquireLock(name),
  });
  return () => Object.assign(session, before);
}

describe("an index phase that fails on an error of the server", function () {
  this.timeout(60_000);
  const schemaId = "index_phase_failed";

  after(() => {
    Schemas.unregister(schemaId);
  });

  it("refuses the writes its unique index would check, then builds the index once the server answers again", async () => {
    await Fresh(schemaId);
    const answerAgain = await RefuseIndexPhase(schemaId);
    const schema = new Schema<{ items: Item }>(schemaId, UNIQUE_PRICE);
    const insert = (id: string) =>
      schema
        .instance()
        .table("items")
        .insert({ _id: id, price: TAKEN_PRICE })
        .run()
        .then(
          () => "stored",
          (err: unknown) => err,
        );
    try {
      expect(String(await insert("early"))).to.match(
        /^Error: Write refused: unique index 'price' on 'index_phase_failed\.items' is not built, because the phase that builds it failed \(.*refused_by_the_test/i,
      );
    } finally {
      answerAgain();
    }
    await WaitForIndexes(schemaId);
    expect(await IndexNames(schemaId)).to.deep.equal(["price"]);
    const duplicate = await insert("duplicate");
    expect(IsDuplicateKeyError(duplicate), String(duplicate)).to.equal(true);
    expect(await Stored(TAKEN_PRICE, schemaId)).to.equal(1);
  });
});
