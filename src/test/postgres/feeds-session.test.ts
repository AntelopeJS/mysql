import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions, type Options } from "../../config";
import { Read } from "../../connection";
import { sql } from "../../statement";
import { Reconnect } from "../tables";
import { Opened, type Row } from "../watch";

const SCHEMA_ID = "feeds_session";
const APPLICATION = "ajs-feeds-session";

function Items() {
  const schema = new Schema<{ items: Row }>(SCHEMA_ID, {
    items: { fields: { name: "string" }, indexes: {} },
  });
  return schema.instance().table("items");
}

describe("the sessions of a change feed on PostgreSQL", function () {
  this.timeout(30_000);
  let restore: Options;

  before(() => {
    restore = GetOptions();
  });

  after(() => Reconnect(restore));

  it("listens over a connection opened with the options of the pool", async () => {
    await Reconnect({
      ...restore,
      pool: { ...restore.pool, application_name: APPLICATION },
    });
    const feed = await Opened(Items(), "listening");
    try {
      const listening = await Read(
        sql`SELECT application_name AS name FROM pg_stat_activity WHERE datname = current_database() AND query LIKE 'LISTEN%'`,
      );
      expect(listening.map((row) => row.get("name"))).to.deep.equal([
        APPLICATION,
      ]);
    } finally {
      await feed.return?.();
    }
  });
});
