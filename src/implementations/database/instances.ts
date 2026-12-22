import type { QueryStage } from "@antelopejs/interface-database/common";

import { type Sql, ident, param, sql } from "../../statement";
import { GetDialect, GetSchemaPrefix, Read, Write } from "../../connection";
import { TableReference } from "../../dialect/names";
import { Atomically } from "./transaction";
import { InstancesOf, SchemaKey } from "./registry";
import {
  DEFAULT_INSTANCE_ID,
  INSTANCE_COLUMN,
  NormalizeInstanceId,
} from "./utils";

/** The registry's table and the two columns of its key, as a statement names them. */
function Registry(): Record<"table" | "schema" | "instance", Sql> {
  const registry = InstancesOf(GetDialect());
  return {
    table: TableReference(registry),
    schema: ident(registry.schema),
    instance: ident(registry.instance),
  };
}

/**
 * Records an instance of a schema and answers the id it was recorded under.
 *
 * Idempotent: creating an instance that already exists is a no-op rather than a conflict, because
 * the contract gives callers no way to ask whether one is already there and they routinely create
 * the same instance on every boot.
 */
export async function CreateInstance(
  schemaId: string,
  stage: QueryStage,
): Promise<string> {
  const instanceId = NormalizeInstanceId("createInstance", stage);
  const dialect = GetDialect();
  await Write(
    dialect.ddl.recordInstance(
      InstancesOf(dialect),
      SchemaKey(schemaId),
      instanceId,
    ),
  );
  return instanceId;
}

/**
 * Deletes an instance's rows from each of the schema's tables, then forgets it, in one transaction.
 *
 * An instance is a discriminator column rather than a namespace, so nothing here drops a table: the
 * same tables still hold every other instance's rows. A failure part way rolls the transaction
 * back, so no rows are left behind for a later `createInstance` of the same id
 * to adopt.
 *
 * @param tableIds The schema's table ids, as the registered declaration names them.
 */
export async function DestroyInstance(
  schemaId: string,
  tableIds: readonly string[],
  stage: QueryStage,
): Promise<void> {
  const instanceId = param(NormalizeInstanceId("destroyInstance", stage));
  const { names } = GetDialect();
  const prefix = GetSchemaPrefix();
  const registry = Registry();
  await Atomically(async (session) => {
    for (const tableId of tableIds) {
      const table = TableReference(names.table(prefix, schemaId, tableId));
      await session.write(
        sql`DELETE FROM ${table} WHERE ${ident(INSTANCE_COLUMN)} = ${instanceId}`,
      );
    }
    await session.write(
      sql`DELETE FROM ${registry.table} WHERE ${registry.schema} = ${param(SchemaKey(schemaId))} AND ${registry.instance} = ${instanceId}`,
    );
  });
}

/** Lists the schema's named instances; the default instance is not one. */
export async function ListInstances(schemaId: string): Promise<string[]> {
  const { table, schema, instance } = Registry();
  const rows = await Read(
    sql`SELECT ${instance} AS id FROM ${table} WHERE ${schema} = ${param(SchemaKey(schemaId))} AND ${instance} <> ${param(DEFAULT_INSTANCE_ID)} ORDER BY ${instance}`,
  );
  return rows.map((row) => String(row.get("id")));
}
