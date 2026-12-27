import type { QueryStage } from "@antelopejs/interface-database/common";
import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";

import { type Sql, ident, param, sql } from "../../statement";
import {
  GetDialect,
  GetSchemaPrefix,
  type HeldConnection,
  Read,
  Write,
} from "../../connection";
import { type NamingSyntax, TableReference } from "../../dialect/names";
import { Atomically, Rerunning } from "./transaction";
import { IsBoolean, IsNumber, IsObject, IsString } from "./guards";
import { InstancesOf, SchemaKey } from "./registry";
import {
  AssertDistinctInstanceId,
  DEFAULT_INSTANCE_ID,
  INSTANCE_COLUMN,
  OptionsOf,
} from "./utils";

const CREATE_INSTANCE = "createInstance";
const DESTROY_INSTANCE = "destroyInstance";

/**
 * The lifecycle stages that resolve an instance id, named once for both the
 * handler map that dispatches them and the errors that report them.
 */
export type InstanceOperation =
  | typeof CREATE_INSTANCE
  | typeof DESTROY_INSTANCE;

/** How a value a caller passed instead of a string is named, first match wins. */
const RECEIVED_KINDS = [
  ["number", IsNumber],
  ["boolean", IsBoolean],
  ["list", Array.isArray],
  ["document", IsObject],
] as const;

/**
 * Resolves the instance id an instance lifecycle stage names.
 *
 * An omitted id means the default instance, which is stored as the empty
 * string rather than as NULL so it compares like any other. An id passed
 * explicitly as `""` is that same default instance, not a named instance whose
 * name happens to be empty — the two are indistinguishable by construction.
 * `CROSS_INSTANCE` selects rows across instances and so has no meaning for an
 * operation that creates, destroys or enumerates one; it is rejected by name so
 * the caller sees which stage refused it. An id longer than the width of an `_instance` column the
 * engine bounds is refused by a message that names the limit, and one the engine would take for
 * another by a message that says why, before any statement runs.
 */
export function NormalizeInstanceId(
  operation: InstanceOperation,
  stage: QueryStage,
  names: Pick<NamingSyntax, "limits" | "ignoresEndSpaces">,
): string {
  const id: unknown = OptionsOf(stage)?.id;
  if (id === CROSS_INSTANCE) {
    throw new Error(
      `${operation} does not accept CROSS_INSTANCE: pass a string id or omit it for the default instance`,
    );
  }
  if (id === undefined || id === null) {
    return DEFAULT_INSTANCE_ID;
  }
  if (!IsString(id)) {
    throw new Error(
      `${operation} expects a string instance id, received ${RECEIVED_KINDS.find(([, test]) => test(id))?.[0] ?? "value"}`,
    );
  }
  const limit = names.limits?.instance;
  if (limit !== undefined && Array.from(id).length > limit) {
    throw new Error(
      `${operation} received an instance id longer than ${limit} characters, the most an instance id may hold`,
    );
  }
  AssertDistinctInstanceId(id, names);
  return id;
}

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
  const dialect = GetDialect();
  const instanceId = NormalizeInstanceId(
    "createInstance",
    stage,
    dialect.names,
  );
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
 * to adopt. One that another transaction deadlocked, such as an index build, runs again whole.
 *
 * @param tableIds The schema's table ids, as the registered declaration names them.
 */
export async function DestroyInstance(
  schemaId: string,
  tableIds: readonly string[],
  stage: QueryStage,
): Promise<void> {
  const { names } = GetDialect();
  const instanceId = param(
    NormalizeInstanceId("destroyInstance", stage, names),
  );
  const prefix = GetSchemaPrefix();
  const registry = Registry();
  const destroy = async (session: HeldConnection) => {
    for (const tableId of tableIds) {
      const table = TableReference(names.table(prefix, schemaId, tableId));
      await session.write(
        sql`DELETE FROM ${table} WHERE ${ident(INSTANCE_COLUMN)} = ${instanceId}`,
      );
    }
    await session.write(
      sql`DELETE FROM ${registry.table} WHERE ${registry.schema} = ${param(SchemaKey(schemaId))} AND ${registry.instance} = ${instanceId}`,
    );
  };
  await Rerunning(() => Atomically(destroy));
}

/** Lists the schema's named instances; the default instance is not one. */
export async function ListInstances(schemaId: string): Promise<string[]> {
  const { table, schema, instance } = Registry();
  const rows = await Read(
    sql`SELECT ${instance} AS id FROM ${table} WHERE ${schema} = ${param(SchemaKey(schemaId))} AND ${instance} <> ${param(DEFAULT_INSTANCE_ID)} ORDER BY ${instance}`,
  );
  return rows.map((row) => String(row.get("id")));
}
