import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { AcquireConnection, type HeldConnection } from "../../connection";
import { WaitForIndexes } from "../../implementations/database/schema";
import { sql } from "../../statement";
import { Run, StoredTable } from "../tables";
import { SettlesWithin } from "../watch";

const SCHEMA_ID = "sqlserver_snapshots";

/** Far longer than a read of one row takes, and far shorter than a test may. */
const PROMPT_MS = 2000;

const REDEFINITIONS = 30;
const READERS = 4;

interface Item {
  _id: string;
  n: number;
}

const schema = new Schema<{ items: Item }>(SCHEMA_ID, {
  items: { fields: { n: "number" }, indexes: {} },
});
const items = () => schema.instance().table("items");

describe("a read on SQL Server", function () {
  this.timeout(60_000);
  let writer: HeldConnection;

  before(() => WaitForIndexes(SCHEMA_ID));

  beforeEach(async () => {
    await items().delete().run();
    await items().insert({ _id: "one", n: 1 }).run();
    writer = await AcquireConnection();
  });

  afterEach(async () => {
    await writer.rollback();
    writer.release();
  });

  it("answers the rows as last committed while a transaction that changed them is open, and holds none of its writes off", async () => {
    await writer.begin("session");
    await writer.write(sql`UPDATE ${StoredTable(SCHEMA_ID)} SET n = 2`);
    const read = Promise.resolve(items().get("one").run());
    expect(await SettlesWithin(read, PROMPT_MS)).to.equal(true);
    expect(await read).to.deep.equal({ _id: "one", n: 1 });

    const cursor = items().cursor();
    expect((await cursor.next()).value).to.deep.equal({ _id: "one", n: 1 });
    const written = writer.write(
      sql`UPDATE ${StoredTable(SCHEMA_ID)} SET n = 3`,
    );
    expect(await SettlesWithin(written, PROMPT_MS)).to.equal(true);
    await cursor.return();
    await writer.commit();
    expect(await items().get("one").run()).to.deep.equal({ _id: "one", n: 3 });
  });

  it("fails on no table whose columns change meanwhile", async () => {
    let isDone = false;
    const reading = Array.from({ length: READERS }, async () => {
      let reads = 0;
      for (; !isDone; reads += 1) {
        expect(await items().run()).to.deep.equal([{ _id: "one", n: 1 }]);
      }
      return reads;
    });
    const table = StoredTable(SCHEMA_ID);
    for (let turn = 0; turn < REDEFINITIONS; turn += 1) {
      await Run(sql`ALTER TABLE ${table} ADD probe int NULL`);
      await Run(sql`ALTER TABLE ${table} DROP COLUMN probe`);
    }
    isDone = true;
    for (const reads of await Promise.all(reading)) {
      expect(reads).to.be.above(0);
    }
  });
});
