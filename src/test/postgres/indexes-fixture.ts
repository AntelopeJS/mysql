import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import type { SchemaDefinition } from "@antelopejs/interface-database/schema";

import { Logger } from "../../logger";
import {
  AcquireConnection,
  GetDialect,
  GetSchemaPrefix,
  type HeldConnection,
  Read,
} from "../../connection";
import { ident, param, sql } from "../../statement";
import { ParseSchema } from "../../implementations/database/fields";
import {
  BuildSchemaPlan,
  type TablePlan,
} from "../../implementations/database/plan";
import { ConvergeTables } from "../../implementations/database/migrate-tables";
import { BuildIndexes } from "../../implementations/database/migrate-indexes";
import { PhysicalName, Run, StoredTable } from "../tables";

interface CatalogIndex {
  readonly name: string;
  readonly definition: string;
  readonly signature: string;
  readonly valid: boolean;
  readonly unique: boolean;
  readonly oid: string;
}

export const FIELDS: SchemaDefinition[string]["fields"] = {
  sku: "string",
  price: "number",
};

export const DEFINITION: SchemaDefinition = {
  items: {
    fields: FIELDS,
    indexes: { sku: { crossInstance: true }, price: {} },
  },
};

export const UNINDEXED: SchemaDefinition = {
  items: { fields: FIELDS, indexes: {} },
};

export const DECLARED_INDEXES = ["items_price", "items_sku", "items_sku__g"];

const POLL_MS = 20;
const POLL_ATTEMPTS = 250;

/** The PostgreSQL schema a schema id's tables live in. */
function Namespace(schemaId: string): string {
  return PhysicalName(schemaId).namespace ?? "";
}

/** Every index of a schema's tables but their primary keys, valid or not, as the catalog has them. */
export async function Catalog(schemaId: string): Promise<CatalogIndex[]> {
  const rows = await Read(
    sql`SELECT c.relname AS name, pg_get_indexdef(c.oid) AS definition, obj_description(c.oid, 'pg_class') AS signature, i.indisvalid AS valid, i.indisunique AS is_unique, c.oid AS oid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ${param(Namespace(schemaId))} AND NOT i.indisprimary ORDER BY c.relname`,
  );
  return rows.map((row) => ({
    name: String(row.get("name")),
    definition: String(row.get("definition")),
    signature: String(row.get("signature")),
    valid: Number(row.get("valid")) === 1,
    unique: Number(row.get("is_unique")) === 1,
    oid: String(row.get("oid")),
  }));
}

/** The names of every index {@link Catalog} answers, one that a stopped build left invalid said to be so. */
export async function BuiltIndexes(schemaId: string): Promise<string[]> {
  const indexes = await Catalog(schemaId);
  return indexes.map(({ name, valid }) => (valid ? name : `${name}, invalid`));
}

/** The tables phase of one registration, which answers the plans its index phase builds from. */
export async function SyncTables(
  schemaId: string,
  definition: SchemaDefinition,
): Promise<readonly TablePlan[]> {
  const dialect = GetDialect();
  const model = ParseSchema(schemaId, definition, () => dialect.names);
  const { tables } = BuildSchemaPlan(schemaId, definition, model, {
    prefix: GetSchemaPrefix(),
    dialect,
  });
  await ConvergeTables(schemaId, tables, "safe", () => true);
  return tables;
}

/** Converges a schema as another process does, outside the registry of this one. */
export async function Sync(
  schemaId: string,
  definition: SchemaDefinition = DEFINITION,
): Promise<void> {
  const plans = await SyncTables(schemaId, definition);
  await BuildIndexes(schemaId, plans).done;
}

export function Reset(schemaId: string): Promise<void> {
  return Run(sql`DROP SCHEMA IF EXISTS ${ident(Namespace(schemaId))} CASCADE`);
}

export async function WaitUntil(
  condition: () => Promise<boolean>,
): Promise<void> {
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    if (await condition()) {
      return;
    }
    await delay(POLL_MS);
  }
  expect.fail("the condition never held");
}

/** Holds a transaction that wrote to the table, which every index build on it waits for. */
export async function HoldWrites(schemaId: string): Promise<HeldConnection> {
  const held = await AcquireConnection();
  await held.begin("session");
  await held.apply(
    sql`LOCK TABLE ${StoredTable(schemaId)} IN ROW EXCLUSIVE MODE`,
  );
  return held;
}

export async function ReleaseWrites(held: HeldConnection): Promise<void> {
  await held.commit();
  held.release();
}

async function CaptureLogs(
  level: "Warn" | "Error",
  work: () => Promise<void>,
): Promise<string[]> {
  const lines: string[] = [];
  const original = Logger[level].bind(Logger);
  Logger[level] = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    await work();
  } finally {
    Logger[level] = original;
  }
  return lines;
}

export function CaptureWarnings(work: () => Promise<void>): Promise<string[]> {
  return CaptureLogs("Warn", work);
}

/** Runs work and answers what it logged as errors, which is how an index phase that fails reports. */
export function CaptureErrors(work: () => Promise<void>): Promise<string[]> {
  return CaptureLogs("Error", work);
}
