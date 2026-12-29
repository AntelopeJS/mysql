import { expect } from "chai";
import {
  type Connection,
  type RowDataPacket,
  createConnection,
} from "mysql2/promise";
import { Schema } from "@antelopejs/interface-database/schema";

import { type Options, GetOptions } from "../../config";
import { PhysicalTable, Reconnect } from "../tables";
import { DeliveredRow, Opened, type Row } from "../watch";

const SCHEMA_ID = "stale-prepared-write";

/** How far before the prepared write the trigger is dated, in seconds. */
const EARLIER_SECONDS = 60;

interface TriggerRow extends RowDataPacket {
  readonly name: string;
}

interface DefinitionRow extends RowDataPacket {
  readonly "SQL Original Statement": string;
}

const schema = new Schema<{ items: Row }>(SCHEMA_ID, {
  items: { fields: { name: "string" }, indexes: {} },
});

const Items = () => schema.instance().table("items");

/** Drops the trigger that logs deletes, and answers the statement that creates it again. */
async function DropDeleteTrigger(admin: Connection): Promise<string> {
  const [[{ name }]] = await admin.query<TriggerRow[]>(
    "SELECT TRIGGER_NAME AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND EVENT_OBJECT_TABLE = ? AND EVENT_MANIPULATION = 'DELETE'",
    [PhysicalTable(SCHEMA_ID)],
  );
  const [[definition]] = await admin.query<DefinitionRow[]>(
    `SHOW CREATE TRIGGER \`${name}\``,
  );
  await admin.query(`DROP TRIGGER \`${name}\``);
  return definition["SQL Original Statement"];
}

describe("a write prepared while the triggers of its table are created", function () {
  this.timeout(60_000);
  let admin: Connection | undefined;
  let options: Options;

  before(async () => {
    options = GetOptions();
    await schema.createInstance().run();
    admin = await createConnection(options.url ?? "");
  });

  after(async () => {
    await Reconnect(options);
    await admin?.end();
    await schema.destroyInstance().run();
  });

  it("runs and is logged, though MariaDB dates the trigger before the prepare", async () => {
    if (!admin) {
      return expect.fail("the admin connection is open");
    }
    const first = await Opened(Items(), "installs");
    await first.return();
    const createTrigger = await DropDeleteTrigger(admin);
    await Reconnect({
      ...options,
      pool: { ...options.pool, connectionLimit: 1 },
    });
    await Items()
      .insert([{ _id: "prepares" }, { _id: "runs" }, { _id: "again" }])
      .run();
    await Items().get("prepares").delete().run();

    await admin.query("SET timestamp = UNIX_TIMESTAMP() - ?", [
      EARLIER_SECONDS,
    ]);
    await admin.query(createTrigger);

    const feed = await Opened(Items(), "opens");
    try {
      expect(await Items().get("runs").delete().run()).to.equal(1);
      expect(await Items().get("again").delete().run()).to.equal(1);
      expect((await DeliveredRow(feed, "runs")).changeType).to.equal("removed");
      expect((await DeliveredRow(feed, "again")).changeType).to.equal(
        "removed",
      );
    } finally {
      await feed.return();
    }
  });
});
