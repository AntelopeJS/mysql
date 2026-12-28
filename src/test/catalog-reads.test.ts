import { expect } from "chai";
import { IsDuplicateKeyError } from "@antelopejs/interface-database";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { GetOptions } from "../config";
import { OnDedicatedConnection } from "../connection";
import { Observe, ObserveAll } from "../implementations/database/observe";
import { Schemas, WaitForIndexes } from "../implementations/database/schema";
import { StartRelayTo } from "../test-external/relays";
import { ident, sql } from "../statement";
import { DEFAULT_PORTS, OnMysql, OnPostgres, OnSqlite } from "./native-sql";
import { NamesOn, PhysicalName, Reconnect, Run } from "./tables";
import { Opened, type Row } from "./watch";

const FEW = "catalog_reads_few";
const MANY = "catalog_reads_many";
const NAMED = "catalog_reads_named";
const ACCENTED = "catalog_reads_accented";
const REINDEXED = "catalog_reads_reindexed";

const FEW_TABLES = 2;
const MANY_TABLES = 9;

const LISTED = {
  items: { fields: { a: "number" }, indexes: { a: {} } },
  others: { fields: { b: "object", c: "string" }, indexes: { c: {} } },
} as const;

/** Two tables whose names an accent-insensitive comparison takes for one. */
const ALIKE = {
  zoé: { fields: { a: "object" }, indexes: { a: {} } },
  zoe: { fields: { b: "object" }, indexes: { b: { unique: true } } },
} as const;

const SKU = { fields: { sku: "string" }, indexes: {} } as const;

/** Fewer round trips than one more for each table that only the larger schema has. */
const LEEWAY = 4;

function TablesOf(count: number): SchemaDefinition {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `t${index}`,
      {
        fields: { a: "number", tag: "string" },
        indexes: { a: {}, tag: { unique: true } },
      },
    ]),
  );
}

/** Has the triggers of a feed log `others`, and answers their names. */
async function WatchOthers(): Promise<string[]> {
  const watched = new Schema<{ others: Row }>(NAMED, LISTED);
  const feed = await Opened(watched.instance().table("others"), "watched");
  await feed.return?.();
  return NamesOn(PhysicalName(NAMED, "others"), "triggers");
}

async function Register(schemaId: string, definition: SchemaDefinition) {
  await Schemas.register(schemaId, definition);
  await WaitForIndexes(schemaId);
}

describe("the catalog reads of a registration", function () {
  this.timeout(60_000);

  after(() => {
    for (const id of [FEW, MANY, NAMED, ACCENTED, REINDEXED]) {
      Schemas.unregister(id);
    }
  });

  it("take as many round trips for a schema of many tables as for one of few", async function () {
    if (OnSqlite()) {
      this.skip();
    }
    await Register(FEW, TablesOf(FEW_TABLES));
    await Register(MANY, TablesOf(MANY_TABLES));
    let sent = 0;
    const saved = GetOptions();
    const url = new URL(saved.url);
    const target = Number(url.port || DEFAULT_PORTS.get(url.protocol));
    const relay = await StartRelayTo(target, (_, fromClient) => {
      sent += fromClient ? 1 : 0;
      return false;
    });
    url.hostname = "127.0.0.1";
    url.port = String(relay.port);
    const sentBy = async (schemaId: string, tables: number) => {
      const before = sent;
      await Register(schemaId, TablesOf(tables));
      return sent - before;
    };
    try {
      await Reconnect({ ...saved, url: url.toString() });
      await sentBy(FEW, FEW_TABLES);
      await sentBy(MANY, MANY_TABLES);
      const few = await sentBy(FEW, FEW_TABLES);
      const many = await sentBy(MANY, MANY_TABLES);
      expect(few).to.be.above(0);
      expect(many).to.be.below(few + LEEWAY);
    } finally {
      await Reconnect(saved);
      await relay.close();
    }
  });

  it("tell each table of a list from the others, one that is not there and one of another case included", async () => {
    if (OnMysql()) {
      const { table } = PhysicalName(NAMED, "ITEMS");
      await Run(sql`CREATE TABLE ${ident(table)} (b int, KEY other (b))`);
    }
    await Register(NAMED, LISTED);
    const triggers = await WatchOthers();
    expect(triggers.length).to.be.above(0);
    const names = ["items", "missing", "others"].map((tableId) =>
      PhysicalName(NAMED, tableId),
    );
    const observed = await OnDedicatedConnection((session) =>
      ObserveAll(session, names),
    );
    const declared = observed.map((table) =>
      table?.columns
        .map(({ name }) => name)
        .filter((name) => ["a", "b", "c"].includes(name)),
    );
    expect(declared).to.deep.equal([["a"], undefined, ["b", "c"]]);
    expect(observed.map((table) => table?.indexes.length)).to.deep.equal([
      1,
      undefined,
      1,
    ]);
    expect(observed.map((table) => table?.triggers)).to.deep.equal([
      [],
      undefined,
      OnPostgres() ? [] : triggers,
    ]);
  });

  it("answer each of two tables whose names differ by an accent as a read of it alone does", async () => {
    await Register(ACCENTED, ALIKE);
    const watched = new Schema<{ zoe: Row }>(ACCENTED, ALIKE);
    const feed = await Opened(watched.instance().table("zoe"), "watched");
    await feed.return?.();
    const names = ["zoé", "zoe"].map((id) => PhysicalName(ACCENTED, id));
    const [together, alone] = await OnDedicatedConnection(async (session) => [
      await ObserveAll(session, names),
      [await Observe(session, names[0]), await Observe(session, names[1])],
    ]);
    expect(alone.map((table) => table?.indexes.length)).to.deep.equal([1, 1]);
    expect(together).to.deep.equal(alone);
  });

  it("build a unique index declared later on the second of two such tables, so it refuses a duplicate", async () => {
    await Register(REINDEXED, { zoé: SKU, zoe: SKU });
    const indexed = {
      zoé: SKU,
      zoe: { ...SKU, indexes: { sku: { unique: true } } },
    };
    await Register(REINDEXED, indexed);
    const items = new Schema<{ zoe: { _id: string; sku: string } }>(
      REINDEXED,
      indexed,
    )
      .instance()
      .table("zoe");
    await items.insert({ _id: "first", sku: "taken" }).run();
    const refusal: unknown = await items
      .insert({ _id: "second", sku: "taken" })
      .run()
      .then(
        () => undefined,
        (err: unknown) => err,
      );
    expect(IsDuplicateKeyError(refusal), String(refusal)).to.equal(true);
  });
});
