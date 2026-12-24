import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { sql } from "../../statement";
import { EnsureTriggers } from "../../implementations/database/change-log";
import { Run, StoredTable } from "../tables";
import {
  CaptureErrors,
  Catalog,
  DEFINITION,
  BuiltIndexes,
  DECLARED_INDEXES,
  FIELDS,
  HoldWrites,
  ReleaseWrites,
  Reset,
  Sync,
  UNINDEXED,
  WaitUntil,
} from "./indexes-fixture";
import {
  GetTablePlan,
  WaitForIndexes,
  WaitForSchemaReady,
} from "../../implementations/database/schema";

const TABLES = 12;
const ROUNDS = 3;
const ROUNDS_TIMEOUT_MS = 30_000;

/** Below PostgreSQL's 1 s `deadlock_timeout`, before which nothing frees a write queued behind DDL. */
const PROMPT_WRITE_MS = 500;

const RELABELLED: SchemaDefinition = {
  items: {
    fields: { ...FIELDS, label: "string" },
    indexes: DEFINITION.items.indexes,
  },
};

/** A schema of many tables, each indexed on every one of its fields. */
function ManyTables(fields: readonly string[]): SchemaDefinition {
  const table = {
    fields: Object.fromEntries(fields.map((field) => [field, "string"])),
    indexes: Object.fromEntries(fields.map((field) => [field, {}])),
  };
  return Object.fromEntries(
    Array.from({ length: TABLES }, (_, position) => [`t${position}`, table]),
  );
}

/** Defines a schema whose index build waits for the answered client to let its writes go. */
async function BlockedBuild(schemaId: string) {
  await Reset(schemaId);
  await Sync(schemaId, UNINDEXED);
  const writes = await HoldWrites(schemaId);
  new Schema(schemaId, DEFINITION);
  await WaitUntil(async () => (await Catalog(schemaId)).length > 0);
  return writes;
}

describe("a definition sent while its tables are being indexed", () => {
  it("adds a column to every table and keeps every index build", async function () {
    this.timeout(ROUNDS_TIMEOUT_MS);
    const errors = await CaptureErrors(async () => {
      for (let round = 0; round < ROUNDS; round++) {
        const schemaId = `build_deadlock_tables_${round}`;
        await Reset(schemaId);
        new Schema(schemaId, ManyTables(["sku"]));
        await WaitForSchemaReady(schemaId);
        new Schema(schemaId, ManyTables(["sku", "label"]));
        await WaitForIndexes(schemaId);

        const indexes = await Catalog(schemaId);
        expect(indexes).to.have.lengthOf(TABLES * 2);
        expect(indexes.every((index) => index.valid)).to.equal(true);
      }
    });
    expect(errors).to.deep.equal([]);
  });

  it("holds back no write to the table while it waits for the build", async () => {
    const schemaId = "build_deadlock_writes";
    const writes = await BlockedBuild(schemaId);
    new Schema(schemaId, RELABELLED);
    await delay(PROMPT_WRITE_MS / 2);

    const write = Run(
      sql`INSERT INTO ${StoredTable(schemaId)} (_id) VALUES ('a')`,
    );
    const first = await Promise.race([
      write.then(() => "written"),
      delay(PROMPT_WRITE_MS, "held back"),
    ]);
    await ReleaseWrites(writes);
    await write;
    await WaitForIndexes(schemaId);

    expect(first).to.equal("written");
    expect(await BuiltIndexes(schemaId)).to.deep.equal(DECLARED_INDEXES);
  });

  it("installs the triggers of a change feed opened during the build", async () => {
    const schemaId = "build_deadlock_triggers";
    const writes = await BlockedBuild(schemaId);
    const errors = await CaptureErrors(async () => {
      const installed = EnsureTriggers(GetTablePlan(schemaId, "items"));
      await delay(PROMPT_WRITE_MS / 2);
      await ReleaseWrites(writes);
      await installed;
      await WaitForIndexes(schemaId);
    });
    expect(errors).to.deep.equal([]);
    expect(await BuiltIndexes(schemaId)).to.deep.equal(DECLARED_INDEXES);
  });
});
