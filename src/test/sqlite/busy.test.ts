import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions, type Options } from "../../config";
import { WaitForSchemaReady } from "../../implementations/database/schema";
import { Reconnect } from "../tables";
import { Pause, SettlesWithin } from "../watch";
import { IsInMemory, OpenedByAnother } from "./file";

const SCHEMA_ID = "busy_file";
const HELD_MS = 300;
const TICK_MS = 5;
const LOCK_TIMEOUT_MS = 200;

const schema = new Schema<{ items: { _id: string; n: number } }>(SCHEMA_ID, {
  items: { fields: { n: "number" }, indexes: {} },
});
const items = () => schema.instance().table("items");

describe("a write while another program holds the file", function () {
  this.timeout(30_000);

  let restore: Options;

  before(async function () {
    if (IsInMemory()) {
      this.skip();
    }
    await WaitForSchemaReady(SCHEMA_ID);
    restore = GetOptions();
  });

  beforeEach(() => items().delete().run());

  it("waits for it without holding the event loop, and then writes", async () => {
    const other = OpenedByAnother();
    other.exec("BEGIN IMMEDIATE");
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, TICK_MS);
    try {
      const write = items().insert({ _id: "late", n: 1 }).run();
      expect(await SettlesWithin(write, HELD_MS)).to.equal(false);
      expect(ticks).to.be.above(HELD_MS / TICK_MS / 4);
      other.exec("COMMIT");
      expect(await write).to.deep.equal(["late"]);
    } finally {
      clearInterval(timer);
      other.close();
    }
  });

  it("lets a read answer all the while, what was last committed", async () => {
    await items().insert({ _id: "before", n: 1 }).run();
    const other = OpenedByAnother();
    try {
      other.exec(
        `BEGIN IMMEDIATE; UPDATE ${SCHEMA_ID}__items SET n = 2 WHERE _id = 'before'`,
      );
      expect(await items().get("before").run()).to.include({ n: 1 });
      other.exec("COMMIT");
      expect(await items().get("before").run()).to.include({ n: 2 });
    } finally {
      other.close();
    }
  });

  it("fails once pool.lockTimeoutMs has passed, and writes nothing later", async () => {
    await Reconnect({ ...restore, pool: { lockTimeoutMs: LOCK_TIMEOUT_MS } });
    const other = OpenedByAnother();
    try {
      other.exec("BEGIN IMMEDIATE");
      const refused = await items()
        .insert({ _id: "refused", n: 1 })
        .run()
        .then(
          () => "written",
          (err: unknown) => String(err),
        );
      expect(refused).to.match(/locked/);
      other.exec("COMMIT");
      await Pause(LOCK_TIMEOUT_MS);
      expect(await items().count().run()).to.equal(0);
    } finally {
      other.close();
      await Reconnect(restore);
    }
  });
});
