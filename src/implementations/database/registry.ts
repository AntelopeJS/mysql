import { randomUUID } from "node:crypto";

import type { Sql } from "../../statement";
import type { Dialect, InstancesTable } from "../../dialect";
import { GetDialect, GetSchemaPrefix } from "../../connection";

/**
 * The table every schema's named instances are recorded in. It is shared by every schema and
 * every prefix in the database, so rows are keyed by {@link SchemaKey}.
 */
export function InstancesOf({ names }: Dialect): InstancesTable {
  return {
    ...names.instances,
    schema: "schema_id",
    instance: "instance_id",
    created: "created_at",
  };
}

/**
 * Everything the module keeps beside the tables it owns, each statement creating its object only
 * when absent. Every tables phase runs them before it converges a table.
 */
export function RegistryStatements(dialect: Dialect): readonly Sql[] {
  const { createInstances, createMarks, createNamespace } = dialect.ddl;
  const { namespace } = dialect.names.instances;
  return [
    ...(namespace !== undefined && createNamespace
      ? [createNamespace(namespace)]
      : []),
    createInstances(InstancesOf(dialect)),
    ...(createMarks ? [createMarks] : []),
    ...dialect.capture.bootstrap(randomUUID()),
  ];
}

/**
 * How the registry and the convergence locks name a schema: the table prefix and the schema id,
 * fitted to an identifier, so two deployments with different prefixes never share an entry.
 */
export function SchemaKey(schemaId: string): string {
  return GetDialect().names.fit(`${GetSchemaPrefix()}${schemaId}`);
}
