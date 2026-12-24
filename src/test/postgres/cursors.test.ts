import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions, type Options } from "../../config";
import { CountOpenCursors } from "../../implementations/database/cursors";
import { Schemas } from "../../implementations/database/schema";
import { Reconnect } from "../tables";

const SCHEMA_ID = "cursors_past_pool";
const CONNECTIONS = 3;
const ROWS = ["a", "b", "c"].map((_id) => ({ _id }));
/** Longer than a read of three rows takes, so a read still pending then is waiting for a connection. */
const WAITING_MS = 300;

describe("cursors that take every connection of the pool", function () {
  this.timeout(30_000);
  const schema = new Schema<{ items: { _id: string } }>(SCHEMA_ID, {
    items: { fields: {}, indexes: {} },
  });
  const items = schema.instance().table("items");
  let restore: Options;

  before(async () => {
    await items.insert(ROWS).run();
    restore = GetOptions();
    await Reconnect({
      ...restore,
      pool: { max: CONNECTIONS },
      cursorBatchSize: 1,
    });
  });

  after(async () => {
    Schemas.unregister(SCHEMA_ID);
    await Reconnect(restore);
  });

  it("leave the next one waiting until one ends, and none is refused", async () => {
    const open = Array.from({ length: CONNECTIONS }, () =>
      items[Symbol.asyncIterator](),
    );
    const firsts = await Promise.all(open.map((cursor) => cursor.next()));
    expect(firsts.map((read) => read.done)).to.deep.equal([
      false,
      false,
      false,
    ]);
    const next = items[Symbol.asyncIterator]();
    const read = next.next();
    expect(await Promise.race([read, delay(WAITING_MS, "waiting")])).to.equal(
      "waiting",
    );
    await open[0].return?.();
    expect((await read).done).to.equal(false);
    await Promise.all([next, ...open].map((cursor) => cursor.return?.()));
    expect(CountOpenCursors()).to.equal(0);
  });
});
