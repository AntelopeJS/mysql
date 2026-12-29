import { expect } from "chai";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { sql } from "../../statement";
import { GetOptions } from "../../config";
import { ConvergingProcess } from "../converging-process";
import { CaptureWarnings } from "../logs";
import { Run, StoredTable } from "../tables";
import {
  BuiltIndexes,
  Catalog,
  DECLARED_INDEXES,
  DEFINITION,
  FIELDS,
  HoldWrites,
  ReleaseWrites,
  Reset,
  Sync,
  UNINDEXED,
  WaitUntil,
} from "./indexes-fixture";
import {
  Schemas,
  WaitForIndexes,
  WaitForSchemaReady,
} from "../../implementations/database/schema";

const CLOSE_DEFINITIONS = 6;
const CLOSE_ROUNDS = 5;

const UNIQUE_SKU: SchemaDefinition = {
  items: { fields: FIELDS, indexes: { sku: { unique: true } } },
};

/** The definitions of a schema that gains one indexed table at a time. */
function GrowingDefinitions(): SchemaDefinition[] {
  const tables = Array.from(
    { length: CLOSE_DEFINITIONS },
    (_, position): [string, SchemaDefinition[string]] => [
      `t${position}`,
      { fields: FIELDS, indexes: { sku: {} } },
    ],
  );
  return tables.map((_, last) => Object.fromEntries(tables.slice(0, last + 1)));
}

/** The definitions of a schema whose one index each definition replaces with another. */
function ReplacedDefinitions(): SchemaDefinition[] {
  return Array.from({ length: CLOSE_DEFINITIONS }, (_, position) => ({
    items: {
      fields: FIELDS,
      indexes: { [`by${position}`]: { fields: ["sku"] } },
    },
  }));
}

/** The definitions of a table that gains one column at a time. */
function WidenedDefinitions(): SchemaDefinition[] {
  const names = Array.from(
    { length: CLOSE_DEFINITIONS },
    (_, position) => `f${position}`,
  );
  return names.map((_, last) => ({
    items: {
      fields: Object.fromEntries(
        names.slice(0, last + 1).map((name) => [name, "string"]),
      ),
      indexes: {},
    },
  }));
}

/** Defines a schema by each definition in turn, 0 ms apart, and answers the indexes it ends with. */
async function DefineClosely(
  schemaId: string,
  definitions: readonly SchemaDefinition[],
): Promise<string[]> {
  await Reset(schemaId);
  for (const definition of definitions) {
    new Schema(schemaId, definition);
  }
  await WaitForIndexes(schemaId);
  return BuiltIndexes(schemaId);
}

describe("definitions of one schema that follow each other closely", () => {
  it("builds every index of a schema that gains a table with each definition", async () => {
    const expected = Array.from(
      { length: CLOSE_DEFINITIONS },
      (_, position) => `t${position}_sku`,
    );
    for (let round = 0; round < CLOSE_ROUNDS; round++) {
      const built = await DefineClosely(
        `indexes_close_growing_${round}`,
        GrowingDefinitions(),
      );
      expect(built).to.deep.equal(expected);
    }
  });

  it("ends with the indexes of the last definition and none of the earlier ones", async () => {
    for (let round = 0; round < CLOSE_ROUNDS; round++) {
      const built = await DefineClosely(
        `indexes_close_replaced_${round}`,
        ReplacedDefinitions(),
      );
      expect(built).to.deep.equal([`items_by${CLOSE_DEFINITIONS - 1}`]);
    }
  });

  it("never converges a definition after the one that replaced it, which would find its columns undeclared", async () => {
    const warnings = await CaptureWarnings(async () => {
      for (let round = 0; round < CLOSE_ROUNDS; round++) {
        await DefineClosely(
          `indexes_close_widened_${round}`,
          WidenedDefinitions(),
        );
      }
    });
    expect(warnings).to.deep.equal([]);
  });

  it("builds the indexes of a schema unregistered and defined again during a build", async () => {
    const schemaId = "indexes_close_unregistered";
    await Reset(schemaId);
    await Sync(schemaId, UNINDEXED);
    const writes = await HoldWrites(schemaId);
    new Schema(schemaId, UNIQUE_SKU);
    await WaitUntil(async () => (await Catalog(schemaId)).length > 0);

    Schemas.unregister(schemaId);
    new Schema(schemaId, DEFINITION);
    await WaitForSchemaReady(schemaId);
    await ReleaseWrites(writes);
    await WaitForIndexes(schemaId);

    expect(await BuiltIndexes(schemaId)).to.deep.equal(DECLARED_INDEXES);
  });

  const PRICED: SchemaDefinition = {
    items: { fields: FIELDS, indexes: { price: {} } },
  };
  for (const [order, first, second] of [
    ["the older", PRICED, DEFINITION],
    ["the newer", DEFINITION, PRICED],
  ] as const) {
    it(`builds every index of two processes when ${order} definition takes the lock first`, async () => {
      const schemaId = "indexes_close_processes";
      await Reset(schemaId);
      await Sync(schemaId, UNINDEXED);
      const writes = await HoldWrites(schemaId);
      const holder = Sync(schemaId, first);
      await WaitUntil(async () => (await Catalog(schemaId)).length > 0);
      const waiter = new ConvergingProcess();
      await waiter.ready();
      waiter.start({ options: GetOptions(), schemaId, definition: second });
      expect(await waiter.waiting()).to.equal("waiting");
      await ReleaseWrites(writes);
      await holder;
      expect(await waiter.ended()).to.equal("converged");

      expect(await BuiltIndexes(schemaId)).to.deep.equal(DECLARED_INDEXES);
    });
  }

  it("builds the indexes of a definition sent while the build of the one before it fails", async () => {
    const schemaId = "indexes_close_after_failure";
    await Reset(schemaId);
    await Sync(schemaId, UNINDEXED);
    await Run(
      sql`INSERT INTO ${StoredTable(schemaId)} (_id, sku) VALUES ('a', 'dup'), ('b', 'dup')`,
    );
    const writes = await HoldWrites(schemaId);
    new Schema(schemaId, UNIQUE_SKU);
    await WaitUntil(async () => (await Catalog(schemaId)).length > 0);

    new Schema(schemaId, DEFINITION);
    await WaitForSchemaReady(schemaId);
    await ReleaseWrites(writes);
    await WaitForIndexes(schemaId);

    expect(await BuiltIndexes(schemaId)).to.deep.equal(DECLARED_INDEXES);
  });
});
