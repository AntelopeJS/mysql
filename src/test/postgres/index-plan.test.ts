import { expect } from "chai";
import { ValueProxy } from "@antelopejs/interface-database";
import {
  CROSS_INSTANCE,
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
  city: string;
  friends: string[];
  seen: { at: Date };
}

interface Tables {
  people: Person;
}

const SCHEMA_ID = "index_plan";
const INSTANCE = "one";
const ROW_COUNT = 20000;
const ROWS_PER_INSERT = 5000;
const DISTINCT_NAMES = 50;
const SEED_TIMEOUT_MS = 60_000;

const DEFINITION: SchemaDefinition = {
  people: {
    fields: {
      name: "string",
      city: "string",
      friends: "string[]",
      seen: { at: "date" },
    },
    indexes: { name: { crossInstance: true }, seenAt: { fields: ["seen.at"] } },
  },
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
    city: `city-${n % DISTINCT_NAMES}`,
    friends: [`name-${n}`],
    seen: { at: new Date(n) },
  }));
  for (let at = 0; at < ROW_COUNT; at += ROWS_PER_INSERT) {
    await People()
      .insert(rows.slice(at, at + ROWS_PER_INSERT))
      .run();
  }
  await Analyze(SCHEMA_ID, "people");
}

describe("a query over an indexed column", () => {
  before(async function () {
    this.timeout(SEED_TIMEOUT_MS);
    await SeedPeople();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("finds the rows whose column is in a constant list through the index", async () => {
    const nodes = await PlanNodes(
      Compiled(
        People().filter((doc) =>
          ValueProxy.constant(["name-001", "name-002"]).includes(
            doc.key("name"),
          ),
        ),
      ),
    );
    const conditions = nodes.map((node) => node["Index Cond"]).join();
    expect(conditions).to.include("name = ANY");
  });

  it("groups a mapped record on its columns, not on a document built for each row", async () => {
    const nodes = await NodeTypes(
      People()
        .map((doc) => ({ key: [doc.key("name"), doc.key("_id")] }))
        .group("key", (rows, key) => ({ key, count: rows.count() })),
    );
    expect(nodes).to.not.include("Subquery Scan");
  });

  it("reads the table once for a page sorted by a nested date, whose index serves no read", async () => {
    const scans = async (index: string) => {
      const page = People().orderBy(index).slice(0, 5);
      const nodes = await PlanNodes(Compiled(page));
      return nodes.filter((node) => node["Relation Name"] === "people").length;
    };
    expect(await scans("seenAt")).to.equal(1);
    expect(await scans("name")).to.be.above(1);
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

  it("counts the distinct values of a column no index covers without sorting them", async () => {
    const nodes = await NodeTypes(People().distinct("city").count());
    expect(nodes).to.include("Seq Scan");
    expect(nodes).to.not.include("Sort");
  });

  it("finds the rows a list names through the index that spans every instance", async () => {
    const everyone = schema.instance(CROSS_INSTANCE).table("people");
    const nodes = await PlanNodes(
      Compiled(People().slice(0, 3).lookup(everyone, "friends", "name")),
    );
    expect(nodes.map((node) => node["Index Name"])).to.include(
      "people_name__g",
    );
  });

  it("reads the elements of a list key without storing them for each row", async () => {
    const nodes = await NodeTypes(
      People().slice(0, 3).lookup(People(), "friends", "name"),
    );
    expect(nodes).to.include("ProjectSet");
    expect(nodes).to.not.include("Function Scan");
  });

  it("holds the stored value a without tests and cuts, not reading it for each", async () => {
    const friends = People().key("friends").cast<Record<string, string>>();
    const nodes = await NodeTypes(friends.without("name-1"));
    expect(nodes).to.include("Subquery Scan");
  });
});
