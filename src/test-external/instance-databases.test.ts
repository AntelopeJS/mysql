import { setTimeout as pause } from "node:timers/promises";
import { expect } from "chai";
import {
  CROSS_INSTANCE,
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import {
  GetOptions,
  type InstanceDatabasesOptions,
  type ResolvedOptions,
} from "../config";
import { Connect } from "../connection";
import { WaitForSchemaReady } from "../implementations/database/schema";
import { OnMysql, OnSqlite, Quoted } from "../test/native-sql";
import {
  ASTRAY,
  AsOwner,
  CENTRAL,
  CreateTenant,
  CreateTenants,
  DatabaseOf,
  DropTenants,
  LISTED,
  MAIN,
  ODD,
  ROW_COUNT,
  SchemaOf,
  TenantSessions,
  UrlOf,
} from "./tenants";

const SETUP_TIMEOUT_MS = 120_000;
const UNLISTED = "gamma";
const IDLE_MS = 400;

interface ShopRow {
  _id?: string;
  id?: number;
  name?: string;
  label?: string;
  n?: number;
  msg?: string;
  code?: number;
  word?: string | null;
}

type ShopTables = Record<
  "accounts" | "codes" | "flags" | "notes" | "raw_log",
  ShopRow
>;

const DEFINITION: SchemaDefinition = {
  accounts: {
    fields: { _id: "string", id: "number", name: "string" },
    indexes: {},
  },
  codes: {
    fields: { _id: "string", id: "number", code: "number", word: "string" },
    indexes: {},
  },
  flags: { fields: { _id: "string", id: "number", n: "number" }, indexes: {} },
  notes: {
    fields: { _id: "string", id: "number", label: "string" },
    indexes: {},
  },
  raw_log: { fields: { msg: "string" }, indexes: {} },
};

let shop: Schema<ShopTables>;

/** Opens the module on the default tenant, with each other one an instance. */
async function ConnectToInstances(
  bounds: Partial<InstanceDatabasesOptions> = {},
): Promise<void> {
  await Connect({
    mode: "external",
    url: UrlOf(MAIN),
    catalog: { enabled: true },
    instanceDatabases: {
      database: DatabaseOf("{instance}"),
      list: { database: CENTRAL, query: "SELECT id FROM tenants ORDER BY id" },
      ...bounds,
    },
  });
  const schemaId = SchemaOf("main");
  shop = new Schema<ShopTables>(schemaId, DEFINITION);
  await WaitForSchemaReady(schemaId);
}

async function FirstAccount(instance?: string): Promise<string | undefined> {
  const row = await shop.instance(instance).table("accounts").get("1").run();
  return row?.name;
}

async function Iterated(instance: string): Promise<ShopRow[]> {
  const rows: ShopRow[] = [];
  for await (const row of shop.instance(instance).table("flags")) {
    rows.push(row);
  }
  return rows;
}

/** What a request was refused with. */
async function Refusal<T>(work: PromiseLike<T>): Promise<string> {
  try {
    await work;
  } catch (err) {
    return String(err);
  }
  return "answered";
}

/** Creates the tenants for a block of tests and connects to them, then gives the suite its own database back. */
function WithTenants(): void {
  let original: Pick<ResolvedOptions, "url" | "catalog"> | undefined;

  before(async function () {
    if (OnSqlite()) {
      this.skip();
    }
    const { url, catalog } = GetOptions();
    await CreateTenants();
    original = { url, catalog };
    await ConnectToInstances();
  });

  after(async () => {
    if (original) {
      await Connect({ mode: "external", ...original });
      await DropTenants();
    }
  });
}

describe("schema instances as databases", function () {
  this.timeout(SETUP_TIMEOUT_MS);
  WithTenants();

  it("lists the ids the list query answers", async () => {
    expect(await shop.listInstances().run()).to.deep.equal(LISTED);
  });

  it("reads the default instance in the database of url, and a named one in its own", async () => {
    expect(await FirstAccount()).to.equal("main account 1");
    expect(await FirstAccount("alpha")).to.equal("alpha account 1");
    expect(await FirstAccount("beta")).to.equal("beta account 1");
    expect(await FirstAccount()).to.equal("main account 1");
  });

  it("reads the database of an instance by its whole id, whatever characters it holds", async () => {
    expect(await FirstAccount(ODD)).to.equal(`${ODD} account 1`);
    expect(await Iterated(ODD)).to.have.length(ROW_COUNT);
  });

  it("reads no other database for an instance whose id holds a step of a path", async () => {
    expect(await Refusal(FirstAccount(ASTRAY))).to.contain(DatabaseOf(ASTRAY));
    expect(await FirstAccount("alpha")).to.equal("alpha account 1");
  });

  it("answers statements of several instances at once, each from its own", async () => {
    const asked = Array.from(
      { length: 30 },
      (_, index) => ["alpha", "beta", "delta", undefined][index % 4],
    );
    expect(await Promise.all(asked.map(FirstAccount))).to.deep.equal(
      asked.map((id) => `${id ?? "main"} account 1`),
    );
  });

  it("refuses an instance whose database differs, naming every difference", async () => {
    const message = await Refusal(FirstAccount("drifted"));
    const schema = SchemaOf("drifted");
    expect(message)
      .to.contain(`database '${DatabaseOf("drifted")}'`)
      .and.to.contain(`${Quoted(schema, "flags")} has no column 'n'`)
      .and.to.contain(`${Quoted(schema, "raw_log")} does not exist`)
      .and.to.match(/label is .*40\)?, where .* was registered/);
  });

  it("refuses a cursor and a write on that instance too, and serves the others", async () => {
    const notes = shop.instance("drifted").table("notes");
    expect(await Refusal(Iterated("drifted"))).to.contain(
      "as it was registered",
    );
    expect(
      await Refusal(notes.insert({ label: "never written" }).run()),
    ).to.contain("as it was registered");
    expect(await FirstAccount("alpha")).to.equal("alpha account 1");
  });

  it("refuses a listed instance that has no database, and serves the others", async () => {
    expect(await Refusal(FirstAccount("missing"))).to.contain(
      DatabaseOf("missing"),
    );
    expect(await FirstAccount("alpha")).to.equal("alpha account 1");
  });

  it("iterates a cursor in the database of its instance", async () => {
    const [alpha, beta] = await Promise.all(["alpha", "beta"].map(Iterated));
    expect(alpha).to.have.length(ROW_COUNT);
    expect(alpha.find((row) => row.id === 1)?.n).to.equal(201);
    expect(beta.find((row) => row.id === 1)?.n).to.equal(301);
  });

  it("writes in the database of its instance and in no other", async () => {
    const notes = (instance?: string) => shop.instance(instance).table("notes");
    const labels = async (instance?: string) =>
      (await notes(instance).run()).map((row) => row.label);
    const [id] = await notes("alpha").insert({ label: "in alpha" }).run();
    expect(await labels("alpha")).to.deep.equal(["in alpha"]);
    await notes("alpha").get(id).update({ label: "changed" }).run();
    expect(await labels("alpha")).to.deep.equal(["changed"]);
    expect([await labels("beta"), await labels()]).to.deep.equal([[], []]);
    expect(await notes("beta").get(id).delete().run()).to.equal(0);
    expect(await notes("alpha").get(id).delete().run()).to.equal(1);
  });

  it("pages a sort by a column that only the database of url keeps unique, each row once", async () => {
    const codes = shop.instance("alpha").table("codes");
    for (const direction of ["asc", "desc"] as const) {
      const ids: (number | undefined)[] = [];
      for (let offset = 0; offset < ROW_COUNT; offset += 5) {
        const page = await codes
          .orderBy("code", direction)
          .slice(offset, 5)
          .run();
        ids.push(...page.map((row) => row.id));
      }
      expect(new Set(ids).size, direction).to.equal(ROW_COUNT);
    }
  });

  it("resets a column to the DEFAULT it has in the database of its instance", async () => {
    const row = shop.instance("alpha").table("codes").get("1");
    await row.update({ word: "other" }).run();
    expect(await row.replace({ id: 1, code: 7 }).run()).to.equal(1);
    expect((await row.run())?.word).to.equal("own");
    expect(await row.replace({ id: 1, code: 7 }).run()).to.equal(0);
  });

  it("refuses a query over two instances, and one over every instance", async () => {
    const accounts = shop.instance("alpha").table("accounts");
    const joined = accounts.lookup(
      shop.instance("beta").table("flags"),
      "id",
      "id",
    );
    expect(await Refusal(joined.run()))
      .to.contain("'alpha'")
      .and.to.contain("'beta'");
    expect(
      await Refusal(
        shop.instance(CROSS_INSTANCE).table("accounts").get("1").run(),
      ),
    ).to.contain("CROSS_INSTANCE");
  });

  it("still refuses to create or destroy an instance", async () => {
    expect(await Refusal(shop.createInstance(UNLISTED).run())).to.contain(
      "manages instances",
    );
    expect(await Refusal(shop.destroyInstance("alpha").run())).to.contain(
      "manages instances",
    );
    expect(await shop.listInstances().run()).to.deep.equal(LISTED);
  });
});

describe("the pools of the databases of schema instances", function () {
  this.timeout(SETUP_TIMEOUT_MS);
  WithTenants();

  it("refuses an id the list does not answer before any connection opens", async () => {
    await ConnectToInstances();
    for (const id of [
      UNLISTED,
      'alpha"; DROP TABLE shop.accounts; --',
      "ALPHA ",
    ]) {
      expect(await Refusal(FirstAccount(id))).to.contain("names no database");
    }
    expect(await TenantSessions()).to.deep.equal([]);
    expect(await FirstAccount("alpha")).to.equal("alpha account 1");
  });

  it("finds an instance the central database lists while the module runs", async () => {
    await CreateTenant("epsilon", LISTED.length);
    try {
      expect(await Refusal(FirstAccount("epsilon"))).to.contain(
        "names no database",
      );
      await AsOwner(["INSERT INTO tenants VALUES ('epsilon')"], CENTRAL);
      await pause(1100);
      expect(await FirstAccount("epsilon")).to.equal("epsilon account 1");
    } finally {
      await AsOwner(["DELETE FROM tenants WHERE id = 'epsilon'"], CENTRAL);
      await ConnectToInstances();
      await AsOwner([`DROP DATABASE ${DatabaseOf("epsilon")}`]);
    }
  });

  it("keeps the pools under maxOpenPools, and closes them once idle", async function () {
    await ConnectToInstances({ maxOpenPools: 2, poolIdleMs: IDLE_MS });
    const instances = ["alpha", "beta", "delta"];
    let isDone = false;
    const seen: number[] = [];
    const watch = (async () => {
      while (!isDone) {
        seen.push(new Set(await TenantSessions()).size);
      }
    })();
    const answers = await Promise.all(
      Array.from({ length: 30 }, (_, index) =>
        FirstAccount(instances[index % 3]),
      ),
    );
    isDone = true;
    await watch;
    expect(answers).to.deep.equal(
      answers.map((_, index) => `${instances[index % 3]} account 1`),
    );
    expect(Math.max(...seen)).to.equal(OnMysql() ? 0 : 2);
    await pause(IDLE_MS * 2);
    expect(await TenantSessions()).to.deep.equal([]);
  });
});
