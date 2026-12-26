import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions, type Options } from "../../config";
import { Read } from "../../connection";
import { Schemas } from "../../implementations/database/schema";
import { sql } from "../../statement";
import { PoolOf } from "../native-sql";
import { Reconnect } from "../tables";
import { DeliveredRow, Opened, type Row, SettlesWithin } from "../watch";

const SCHEMA_ID = "failed_convergence";
const WATCHED_ID = "failed_convergence_watched";

/** Far longer than a feed takes to deliver an event. */
const PROMPT_MS = 5000;

describe("a change of a table that SQL Server refuses part way", function () {
  this.timeout(30_000);
  let restore: Options;

  before(async () => {
    restore = GetOptions();
    await Reconnect({
      ...restore,
      pool: PoolOf(1),
      migrations: "destructive",
    });
  });

  after(async () => {
    Schemas.unregister(SCHEMA_ID);
    Schemas.unregister(WATCHED_ID);
    await Reconnect(restore);
  });

  it("leaves no connection whose writes a feed misses, nor one that waits less for a lock", async () => {
    const watched = new Schema<{ items: Row }>(WATCHED_ID, {
      items: { fields: { name: "string" }, indexes: {} },
    });
    const items = watched.instance().table("items");
    const feed = await Opened(items, "probe");
    try {
      const texts = new Schema<{ items: Row }>(SCHEMA_ID, {
        items: { fields: { name: "string" }, indexes: {} },
      });
      await texts.instance().table("items").insert({ name: "no number" }).run();
      const failure = await Schemas.register(SCHEMA_ID, {
        items: { fields: { name: "number" }, indexes: {} },
      }).then(
        () => "converged",
        (err: unknown) => String(err),
      );
      expect(failure).to.contain("retypeColumn 'name'");

      await items.insert({ _id: "missed", name: "a" }).run();
      await items.get("missed").update({ name: "b" }).run();
      const missed = DeliveredRow(feed, "missed");
      expect(await SettlesWithin(missed, PROMPT_MS)).to.equal(true);
      expect(await missed).to.have.property("changeType", "added");

      const [session] = await Read(sql`SELECT @@LOCK_TIMEOUT AS wait`);
      expect(session.get("wait")).to.equal(-1);
    } finally {
      await feed.return?.();
    }
  });
});
