import { expect } from "chai";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { GetOptions, type Options } from "../config";
import { AcquireConnection } from "../connection";
import { Schemas } from "../implementations/database/schema";
import { type Relay, StartRelayTo } from "../test-external/relays";
import { OnPostgres, OnSqlite, PoolOf } from "./native-sql";
import { Reconnect } from "./tables";

interface Item {
  _id: string;
  label: string;
}

interface Tables {
  items: Item;
}

const DEFINITION: SchemaDefinition = {
  items: { fields: { label: "string" }, indexes: {} },
};

const RETYPED: SchemaDefinition = {
  items: { fields: { label: "number" }, indexes: {} },
};

const IDS = [
  "unreachable-defined",
  "unreachable-refused",
  "unreachable-pool-busy",
];

const WAIT_MS = 500;

const AT_ONCE = 20;

const DEFAULT_PORTS: ReadonlyMap<string, number> = new Map([
  ["postgres:", 5432],
  ["postgresql:", 5432],
  ["mysql:", 3306],
  ["mariadb:", 3306],
  ["sqlserver:", 1433],
  ["mssql:", 1433],
]);

let saved: Options;
let relay: Relay;
let port: number;
let target: number;

function Count(schema: Schema<Tables>) {
  return schema.instance().table("items").count().run();
}

async function Failure(work: PromiseLike<unknown>): Promise<Error> {
  try {
    await work;
  } catch (err) {
    if (err instanceof Error) {
      return err;
    }
    throw err;
  }
  throw new Error("the query succeeded");
}

function FailuresOf(schema: Schema<Tables>) {
  return Promise.all(
    Array.from({ length: AT_ONCE }, () => Failure(Count(schema))),
  );
}

describe("a schema defined while the database is unreachable", function () {
  this.timeout(60_000);

  before(async function () {
    if (OnSqlite()) {
      this.skip();
    }
    saved = GetOptions();
    const url = new URL(GetOptions().url);
    target = Number(url.port || DEFAULT_PORTS.get(url.protocol));
    relay = await StartRelayTo(target);
    port = relay.port;
    url.hostname = "127.0.0.1";
    url.port = String(port);
    await Reconnect({ ...saved, url: url.toString() });
  });

  after(async () => {
    if (OnSqlite()) {
      return;
    }
    for (const id of IDS) {
      Schemas.unregister(id);
    }
    await Reconnect(saved);
    await relay.close();
  });

  it("answers queries once the database is back, after one attempt for those at once", async () => {
    await relay.close();
    const schema = new Schema<Tables>(IDS[0], DEFINITION);
    await Failure(Count(schema));
    expect(new Set(await FailuresOf(schema)).size).to.equal(1);

    relay = await StartRelayTo(target, undefined, port);
    const counts = await Promise.all(
      Array.from({ length: AT_ONCE }, () => Count(schema)),
    );
    expect(counts).to.deep.equal(Array.from({ length: AT_ONCE }, () => 0));
  });

  it("answers queries after a wait for a pooled connection timed out", async function () {
    if (!OnPostgres()) {
      this.skip();
    }
    const current = GetOptions();
    await Reconnect({
      ...current,
      pool: { ...PoolOf(1), connectionTimeoutMillis: WAIT_MS },
    });
    const schema = new Schema<Tables>(IDS[2], DEFINITION);
    const held = await AcquireConnection();
    try {
      await Failure(Count(schema));
    } finally {
      held.release();
    }
    expect(await Count(schema)).to.equal(0);
    await Reconnect(current);
  });

  it("stays refused, with its message, when the database refused the schema", async () => {
    const schema = new Schema<Tables>(IDS[1], DEFINITION);
    await Count(schema);
    const refused = new Schema<Tables>(IDS[1], RETYPED);
    const first = await Failure(Count(refused));
    expect(first.message).to.not.equal("");
    expect(await Failure(Count(refused))).to.equal(first);
  });
});
