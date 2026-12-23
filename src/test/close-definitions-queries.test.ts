import { expect } from "chai";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { Schemas } from "../implementations/database/schema";
import { OnPostgres } from "./native-sql";

const FIELDS = { sku: "string", price: "number" } as const;

const UNINDEXED: SchemaDefinition = {
  items: { fields: FIELDS, indexes: {} },
};

interface Item {
  _id?: string;
  sku: string;
  label?: string;
}

interface Tables {
  items: Item;
}

interface Waiting {
  answer: Promise<string>;
}

const ROUNDS = 5;

const LABELLED: SchemaDefinition = {
  items: { fields: { ...FIELDS, label: "string" }, indexes: {} },
};

/** Refused by `safe` migrations on a table that already stores `sku` as text. */
const RETYPED: SchemaDefinition = {
  items: { fields: { ...FIELDS, sku: "number" }, indexes: {} },
};

function Settle(query: PromiseLike<Item[]>): Promise<string> {
  return Promise.resolve(query).then(
    (rows) => `${rows.length} rows`,
    (err: unknown) => String(err),
  );
}

/** Defines the schema, sends a query, and lets it reach the gate it waits at. */
async function QueryFirstDefinition(schemaId: string): Promise<Waiting> {
  const schema = new Schema<Tables>(schemaId, UNINDEXED);
  const items = schema.instance().table("items");
  const answer = Settle(items.run());
  await nextTurn();
  return { answer };
}

describe("a query sent before its schema is defined again", function () {
  this.timeout(30_000);

  it("runs once the last definition has converged", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const schemaId = `queries_replaced_${round}`;
      const { answer } = await QueryFirstDefinition(schemaId);
      const schema = new Schema<Tables>(schemaId, LABELLED);
      const labelled = schema
        .instance()
        .table("items")
        .filter((item) => item.key("label").eq("none"));

      expect(await answer).to.equal("0 rows");
      expect(await Settle(labelled.run())).to.equal("0 rows");
    }
  });

  it("is refused with the reason when the last definition cannot converge", async () => {
    const schemaId = "queries_replacement_fails";
    await Schemas.register(schemaId, UNINDEXED);
    Schemas.unregister(schemaId);
    const { answer } = await QueryFirstDefinition(schemaId);
    new Schema(schemaId, RETYPED);

    expect(await answer).to.contain(
      `the schema declares ${OnPostgres() ? "double precision" : "double"}`,
    );
  });

  it("is refused when the schema is unregistered", async () => {
    const schemaId = "queries_unregistered";
    const { answer } = await QueryFirstDefinition(schemaId);
    Schemas.unregister(schemaId);

    expect(await answer).to.contain(`Unknown schema '${schemaId}'`);
  });
});
