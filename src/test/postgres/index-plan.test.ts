import { expect } from "chai";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { WaitForIndexes } from "../../implementations/database/schema";
import { Compiled } from "../compiled";
import { PlanNodes } from "../plans";
import { Analyze } from "../tables";
import { Reset } from "./indexes-fixture";

interface Person {
  _id: string;
  name: string;
}

interface Tables {
  people: Person;
}

const SCHEMA_ID = "index_plan";
const INSTANCE = "one";
const ROW_COUNT = 20000;
const DISTINCT_NAMES = 50;
const SEED_TIMEOUT_MS = 60_000;

const DEFINITION: SchemaDefinition = {
  people: { fields: { name: "string" }, indexes: { name: {} } },
};

let schema: Schema<Tables>;

function People() {
  return schema.instance(INSTANCE).table("people");
}

async function NodeTypes(
  query: Parameters<typeof Compiled>[0],
): Promise<string[]> {
  const nodes = await PlanNodes(Compiled(query));
  return nodes.map((node) => node["Node Type"]);
}

async function SeedPeople(): Promise<void> {
  await Reset(SCHEMA_ID);
  schema = new Schema<Tables>(SCHEMA_ID, DEFINITION);
  await WaitForIndexes(SCHEMA_ID);
  await schema.createInstance(INSTANCE).run();
  const rows = Array.from({ length: ROW_COUNT }, (_, n) => ({
    _id: `person-${n}`,
    name: `name-${String(n % DISTINCT_NAMES).padStart(3, "0")}`,
  }));
  await People().insert(rows).run();
  await Analyze(SCHEMA_ID, "people");
}

describe("an aggregate over a mapped column", () => {
  before(async function () {
    this.timeout(SEED_TIMEOUT_MS);
    await SeedPeople();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("groups a mapped record on its columns, not on a document built for each row", async () => {
    const nodes = await NodeTypes(
      People()
        .map((doc) => ({ key: [doc.key("name"), doc.key("_id")] }))
        .group("key", (rows, key) => ({ key, count: rows.count() })),
    );
    expect(nodes).to.not.include("Subquery Scan");
  });

  it("reads the minimum through the index, not by scanning every row", async () => {
    const nodes = await NodeTypes(
      People()
        .map((doc) => doc.key("name"))
        .min(),
    );
    expect(nodes).to.include("Limit");
    expect(nodes).to.not.include("Seq Scan");
  });

  it("reads the maximum through the index, not by scanning every row", async () => {
    const nodes = await NodeTypes(
      People()
        .map((doc) => doc.key("name"))
        .max(),
    );
    expect(nodes).to.include("Limit");
    expect(nodes).to.not.include("Seq Scan");
  });
});
