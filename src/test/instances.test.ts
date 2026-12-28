import { expect } from "chai";
import type { QueryStage } from "@antelopejs/interface-database/common";
import {
  CROSS_INSTANCE,
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { type Sql, sql } from "../statement";
import { Read } from "../connection";
import {
  CreateInstance,
  DestroyInstance,
  ListInstances,
} from "../implementations/database/instances";
import { Schemas } from "../implementations/database/schema";
import { NativeSql, OnPostgres, OnSqlServer } from "./native-sql";
import { IndexesRead } from "./plans";
import { Run, StoredTable } from "./tables";
import { Compiled } from "./compiled";
import { Opened, type Row } from "./watch";

const SCHEMA_ID = "instances_registry";
const OTHER_SCHEMA_ID = "instances_neighbour";

const DEFINITION: SchemaDefinition = {
  items: { fields: { name: "string" }, indexes: {} },
  notes: { fields: { text: "string" }, indexes: {} },
};

interface Item {
  _id: string;
  _instance?: string;
  name: string;
}

const schema = new Schema<{ items: Item }>(SCHEMA_ID, DEFINITION);

function Create(id?: string): QueryStage {
  return { stage: "createInstance", args: [], options: { id } };
}

function Destroy(id?: string): QueryStage {
  return { stage: "destroyInstance", args: [], options: { id } };
}

function Table(schemaId: string, tableId: string): Sql {
  return StoredTable(schemaId, tableId);
}

/** What a request was refused with. */
function Refusal(work: PromiseLike<unknown>): PromiseLike<string> {
  return work.then(() => "answered", String);
}

/** One row per table for each of the default instance, `alpha` and `beta`. */
async function Seed(schemaId: string): Promise<void> {
  for (const tableId of ["items", "notes"]) {
    const table = Table(schemaId, tableId);
    await Run(sql`DELETE FROM ${table}`);
    await Run(
      sql`INSERT INTO ${table} (_id, _instance) VALUES ('row', ''), ('row', 'alpha'), ('row', 'beta')`,
    );
  }
}

async function InstancesWithRows(
  schemaId: string,
  tableId: string,
): Promise<string[]> {
  const rows = await Read(
    sql`SELECT _instance AS instance FROM ${Table(schemaId, tableId)} ORDER BY _instance`,
  );
  return rows.map((row) => String(row.get("instance")));
}

describe("the instance registry", function () {
  this.timeout(30_000);
  before(async () => {
    await Schemas.register(SCHEMA_ID, DEFINITION);
    await Schemas.register(OTHER_SCHEMA_ID, DEFINITION);
  });

  beforeEach(async () => {
    for (const schemaId of [SCHEMA_ID, OTHER_SCHEMA_ID]) {
      await Seed(schemaId);
      for (const id of await ListInstances(schemaId)) {
        await DestroyInstance(schemaId, [], Destroy(id));
      }
    }
  });

  after(() => {
    Schemas.unregister(SCHEMA_ID);
    Schemas.unregister(OTHER_SCHEMA_ID);
  });

  it("lists the named instances created, once each, and never the default one", async () => {
    expect(await CreateInstance(SCHEMA_ID, Create("beta"))).to.equal("beta");
    expect(await CreateInstance(SCHEMA_ID, Create("alpha"))).to.equal("alpha");
    expect(await CreateInstance(SCHEMA_ID, Create("alpha"))).to.equal("alpha");
    expect(await CreateInstance(SCHEMA_ID, Create())).to.equal("");
    expect(await ListInstances(SCHEMA_ID)).to.deep.equal(["alpha", "beta"]);
    expect(await ListInstances(OTHER_SCHEMA_ID)).to.deep.equal([]);
  });

  it("destroys an instance's rows in every table of its schema and forgets it, nothing else", async () => {
    await CreateInstance(SCHEMA_ID, Create("alpha"));
    await CreateInstance(SCHEMA_ID, Create("beta"));
    await CreateInstance(OTHER_SCHEMA_ID, Create("alpha"));
    await DestroyInstance(SCHEMA_ID, ["items", "notes"], Destroy("alpha"));
    expect(await ListInstances(SCHEMA_ID)).to.deep.equal(["beta"]);
    expect(await InstancesWithRows(SCHEMA_ID, "items")).to.deep.equal([
      "",
      "beta",
    ]);
    expect(await InstancesWithRows(SCHEMA_ID, "notes")).to.deep.equal([
      "",
      "beta",
    ]);
    expect(await ListInstances(OTHER_SCHEMA_ID)).to.deep.equal(["alpha"]);
    expect(await InstancesWithRows(OTHER_SCHEMA_ID, "items")).to.deep.equal([
      "",
      "alpha",
      "beta",
    ]);
  });

  it("changes nothing when destroying fails part way", async () => {
    await CreateInstance(SCHEMA_ID, Create("alpha"));
    const failed = await DestroyInstance(
      SCHEMA_ID,
      ["items", "missing"],
      Destroy("alpha"),
    ).then(
      () => false,
      () => true,
    );
    expect(failed, "a table that does not exist fails the destroy").to.equal(
      true,
    );
    expect(await ListInstances(SCHEMA_ID)).to.deep.equal(["alpha"]);
    expect(await InstancesWithRows(SCHEMA_ID, "items")).to.deep.equal([
      "",
      "alpha",
      "beta",
    ]);
  });

  it("reads instances by id through the primary key, the default one comparing as SQL NULL", async () => {
    const all = () => schema.instance(CROSS_INSTANCE).table("items");
    const named = [
      all().getAll(["", "beta"], "_instance"),
      all().filter((row) => row.key("_instance").eq("beta")),
    ];
    for (const query of named) {
      const rows = await query.run();
      expect(rows.map((row) => row._instance)).to.deep.equal(["beta"]);
      expect(await IndexesRead(Compiled(query))).to.include(
        NativeSql().primaryKey("items"),
      );
    }
    const equal = await all()
      .orderBy("_instance")
      .map((row) => row.key("_instance").eq("beta"))
      .run();
    expect(equal).to.deep.equal(
      OnPostgres() ? [false, true, null] : [null, false, true],
    );
  });
});

describe("rows sorted by their instance, reduced to an answer no order changes", function () {
  this.timeout(30_000);
  before(async () => {
    await Schemas.register(SCHEMA_ID, DEFINITION);
    await Seed(SCHEMA_ID);
  });
  after(() => Schemas.unregister(SCHEMA_ID));

  it("answers the count, the distinct values and the groups of the rows", async () => {
    const sorted = () =>
      schema.instance(CROSS_INSTANCE).table("items").orderBy("_instance");
    expect(await sorted().count().run()).to.equal(3);
    expect(await sorted().distinct("_id").run()).to.deep.equal(["row"]);
    const groups = sorted().group("_id", (stream, id) => ({
      id,
      count: stream.count(),
    }));
    expect(await groups.run()).to.deep.equal([{ id: "row", count: 3 }]);
  });
});

describe("an instance id that ends in a space", function () {
  this.timeout(30_000);
  before(() => Schemas.register(SCHEMA_ID, DEFINITION));
  beforeEach(() => Seed(SCHEMA_ID));
  after(() => Schemas.unregister(SCHEMA_ID));

  it("is never taken for the one without", async () => {
    for (const id of ["alpha", ""]) {
      const spaced = `${id} `;
      const items = schema.instance(spaced).table("items");
      const others = schema.instance().table("items");
      const uses = [
        () => items.run(),
        () => items.get("row").update({ name: "changed" }).run(),
        () => items.insert({ _id: "row", name: "spaced" }).run(),
        () =>
          items
            .insert({ _id: "row", name: "x" }, { conflict: "replace" })
            .run(),
        () => items.get("row").delete().run(),
        () => others.union(items).run(),
        () => CreateInstance(SCHEMA_ID, Create(spaced)),
        () => DestroyInstance(SCHEMA_ID, ["items"], Destroy(spaced)),
      ];
      for (const use of uses) {
        const refusal = await Refusal(use());
        if (OnSqlServer()) {
          expect(refusal).to.contain("ends in a space");
        } else {
          expect(refusal).to.equal("answered");
        }
      }
    }
    expect(await InstancesWithRows(SCHEMA_ID, "items")).to.deep.equal([
      "",
      "alpha",
      "beta",
    ]);
    const [kept] = await schema.instance("alpha").table("items").run();
    expect(kept.name ?? "unnamed").to.equal("unnamed");
  });

  it("has a feed of its own", async function () {
    const watched = new Schema<{ items: Row }>(SCHEMA_ID, DEFINITION);
    const items = watched.instance("alpha ").table("items");
    if (OnSqlServer()) {
      const feed = items.changes().cursor();
      expect(await Refusal(feed.next())).to.contain("ends in a space");
      return;
    }
    const feed = await Opened(items, "probe");
    await schema.instance("alpha").table("items").insert({ name: "a" }).run();
    await items.insert({ _id: "own", name: "b" }).run();
    const { value } = await feed.next();
    await feed.return?.();
    await items.delete().run();
    expect(value).to.have.nested.property("newValue._id", "own");
  });
});
