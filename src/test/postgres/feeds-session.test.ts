import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions, type Options } from "../../config";
import { AcquireConnection, Read } from "../../connection";
import { sql } from "../../statement";
import { Reconnect, Run, StoredTable } from "../tables";
import { Opened, type Row } from "../watch";

const SCHEMA_ID = "feeds_session";
const OWN_SCHEMA = sql`feeds_session_functions`;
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

  after(async () => {
    await Run(sql`DROP SCHEMA IF EXISTS ${OWN_SCHEMA} CASCADE`);
    await Reconnect(restore);
  });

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

  it("logs a row as it was written, whatever functions the writer's search_path finds first", async () => {
    await Items().count().run();
    await Run(sql`ALTER FUNCTION __antelope.changes_added() RESET ALL`);
    await Reconnect(restore);
    await Run(sql`CREATE SCHEMA ${OWN_SCHEMA}`);
    await Run(
      sql`CREATE FUNCTION ${OWN_SCHEMA}.to_jsonb(anyelement) RETURNS jsonb LANGUAGE sql AS $fn$ SELECT '{"_id": "other", "_instance": ""}'::jsonb $fn$`,
    );
    const feed = await Opened(Items(), "probe");
    const writer = await AcquireConnection();
    try {
      await writer.apply(sql`SET search_path = ${OWN_SCHEMA}, pg_catalog`);
      await writer.write(
        sql`INSERT INTO ${StoredTable(SCHEMA_ID)} (_instance, _id, name) VALUES ('', 'written', 'a')`,
      );
      const { value } = await feed.next();
      expect(value).to.deep.equal({
        changeType: "added",
        newValue: { _id: "written", name: "a" },
      });
    } finally {
      writer.destroy();
      await feed.return?.();
    }
  });
});
