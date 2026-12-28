import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { GetOptions, type Options } from "../../config";
import { AcquireConnection, type HeldConnection } from "../../connection";
import { Schemas } from "../../implementations/database/schema";
import { sql } from "../../statement";
import { Reconnect, StoredTable } from "../tables";

const SCHEMA_ID = "sqlserver_statement_limit";
const LIMIT_MS = 1500;

/** Longer than the limit, and shorter than convergence waits for a lock. */
const HELD_MS = 3000;

interface Item {
  _id: string;
  n: number;
}

const DEFINITION: SchemaDefinition = {
  items: { fields: { n: "number" }, indexes: {} },
};

const WIDENED: SchemaDefinition = {
  items: { fields: { n: "number", added: "string" }, indexes: {} },
};

const schema = new Schema<{ items: Item }>(SCHEMA_ID, DEFINITION);
const items = () => schema.instance().table("items");

function MessageOf(work: PromiseLike<unknown>): Promise<string> {
  return Promise.resolve(work).then(
    () => "answered",
    (err: unknown) => String(err),
  );
}

describe("statementTimeoutMs on SQL Server", function () {
  this.timeout(60_000);
  let restore: Options;
  let holder: HeldConnection;

  before(async () => {
    restore = GetOptions();
    await Schemas.register(SCHEMA_ID, DEFINITION);
    await items().insert({ _id: "one", n: 1 }).run();
    await Reconnect({ ...restore, statementTimeoutMs: LIMIT_MS });
  });

  after(async () => {
    Schemas.unregister(SCHEMA_ID);
    await Reconnect(restore);
  });

  beforeEach(async () => {
    holder = await AcquireConnection();
    await holder.begin("session");
  });

  afterEach(async () => {
    await holder.rollback();
    holder.release();
  });

  it("stops a write that waits past it, which then changed nothing and leaves its connection usable", async () => {
    await holder.write(sql`UPDATE ${StoredTable(SCHEMA_ID)} SET n = 2`);
    const started = Date.now();
    const answer = await MessageOf(items().get("one").update({ n: 3 }).run());
    expect(answer).to.contain("Timeout");
    expect(Date.now() - started).to.be.within(LIMIT_MS / 2, HELD_MS);
    await holder.rollback();
    expect(await items().get("one").run()).to.deep.equal({ _id: "one", n: 1 });
  });

  it("does not stop convergence, which waits past it for a table another transaction holds", async () => {
    await holder.read(
      sql`SELECT COUNT(*) AS n FROM ${StoredTable(SCHEMA_ID)} WITH (TABLOCKX, HOLDLOCK)`,
    );
    const registered = MessageOf(Schemas.register(SCHEMA_ID, WIDENED));
    await delay(HELD_MS);
    await holder.commit();
    expect(await registered).to.equal("answered");
    await items().insert({ _id: "two", n: 2 }).run();
    expect(await items().count().run()).to.equal(2);
  });
});
