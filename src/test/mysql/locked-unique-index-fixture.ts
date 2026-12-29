import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import {
  type Connection,
  type RowDataPacket,
  createConnection,
} from "mysql2/promise";
import type { SchemaDefinition } from "@antelopejs/interface-database/schema";

import { type Sql, param, sql } from "../../statement";
import { Bind } from "../bind";
import {
  AcquireConnection,
  GetDialect,
  Read,
  type HeldConnection,
} from "../../connection";
import { LockName } from "../../implementations/database/locks";
import { SchemaKey } from "../../implementations/database/registry";
import { Schemas, WaitForIndexes } from "../../implementations/database/schema";
import { PhysicalTable, Run, StoredTable } from "../tables";

export interface Item {
  _id?: string;
  price?: number;
}

const FIELDS = { price: "number" } as const;
export const BARE: SchemaDefinition = {
  items: { fields: FIELDS, indexes: {} },
  others: { fields: FIELDS, indexes: {} },
};
export const UNIQUE_PRICE: SchemaDefinition = {
  items: { fields: FIELDS, indexes: { price: { unique: true } } },
  others: { fields: FIELDS, indexes: { price: { unique: true } } },
};

/** Longer than the phase's second pass takes to start and to time out on the lock once. */
export const LATER_PASS_MS = 5000;

/** Longer than one shortened `ALTER` waits for its lock and the pause before the next attempt. */
export const NEXT_ATTEMPT_MS = 4000;

/** How long an `ALTER` the phase runs takes to show in the process list, or to leave it once killed. */
export const SETTLE_MS = 1000;

const POLL_MS = 100;

/** The schema's tables without indexes, `items` holding one row. */
export async function Fresh(schemaId: string): Promise<void> {
  for (const tableId of ["items", "others"]) {
    await Run(sql`DROP TABLE IF EXISTS ${StoredTable(schemaId, tableId)}`);
  }
  await Schemas.register(schemaId, BARE);
  await WaitForIndexes(schemaId);
  await Run(
    sql`INSERT INTO ${StoredTable(schemaId)} (_id, _instance, price) VALUES ('seed', '', 1)`,
  );
}

/** An open transaction that has read `items`, which holds off any `ALTER` on it until it ends. */
export async function HoldTable(schemaId: string): Promise<HeldConnection> {
  const connection = await AcquireConnection();
  await Run(sql`START TRANSACTION`, connection);
  await connection.read(sql`SELECT _id FROM ${StoredTable(schemaId)} LIMIT 1`);
  return connection;
}

export async function Release(connection: HeldConnection): Promise<void> {
  await Run(sql`COMMIT`, connection);
  connection.release();
}

export async function IndexNames(
  schemaId: string,
  tableId: "items" | "others" = "items",
): Promise<string[]> {
  const rows = await Read(
    sql`SELECT DISTINCT INDEX_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${param(PhysicalTable(schemaId, tableId))} AND INDEX_NAME <> 'PRIMARY' ORDER BY INDEX_NAME`,
  );
  return rows.map((row) => String(row.get("name")));
}

/** Whether a statement altering `items` is running on the server right now. */
async function IsAltering(schemaId: string): Promise<boolean> {
  const pattern = `ALTER TABLE \`${PhysicalTable(schemaId)}\`%`;
  const rows = await Read(
    sql`SELECT ID FROM information_schema.PROCESSLIST WHERE INFO LIKE ${param(pattern)}`,
  );
  return rows.length > 0;
}

/** How many polls over `ms` found `items` being altered. */
export async function AlteringPolls(
  schemaId: string,
  ms: number,
): Promise<number> {
  let found = 0;
  for (const end = Date.now() + ms; Date.now() < end;) {
    found += Number(await IsAltering(schemaId));
    await delay(POLL_MS);
  }
  return found;
}

export async function Stored(price: number, schemaId: string): Promise<number> {
  const rows = await Read(
    sql`SELECT COUNT(*) AS n FROM ${StoredTable(schemaId)} WHERE price = ${param(price)}`,
  );
  return Number(rows[0]?.get("n"));
}

/** The statement that takes the schema's lock of a phase at once, as another process's phase does. */
export async function TakePhaseLock(
  schemaId: string,
  phase: "tables" | "indexes",
): Promise<Sql> {
  const dialect = GetDialect();
  const name = await LockName(
    { read: Read },
    dialect,
    phase,
    SchemaKey(schemaId),
  );
  return dialect.session.acquireLock(name);
}

/** A connection of another process, outside this one's pool, holding the lock of a phase of each schema. */
export async function HoldIndexPhasesElsewhere(
  url: string,
  schemaIds: readonly string[],
  phase: "tables" | "indexes" = "indexes",
): Promise<Connection> {
  const elsewhere = await createConnection(url);
  for (const schemaId of schemaIds) {
    const take = Bind(await TakePhaseLock(schemaId, phase));
    const [rows] = await elsewhere.query<RowDataPacket[]>(take.sql, [
      ...take.args,
    ]);
    expect(Number(rows[0]?.acquired), "the lock is free to take").to.equal(1);
  }
  return elsewhere;
}
