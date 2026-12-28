import assert from "node:assert";
import type {
  IndexDefinition,
  SchemaDefinition,
  TableDefinition,
} from "@antelopejs/interface-database/schema";

import { Logger } from "../../logger";
import { GetOptions, IsExternal } from "../../config";
import {
  GetDialect,
  GetSchemaPrefix,
  IsUnacquired,
  PoolGeneration,
} from "../../connection";
import {
  BuildIndexes,
  StopSchemaIndexBuilds,
  SupersedeIndexBuilds,
  type IndexPhaseEnd,
} from "./migrate-indexes";
import type { UnbuiltUniqueIndex, UniqueGate } from "./unbuilt-unique";
import { ConvergeTables } from "./migrate-tables";
import { ParseSchema, type SchemaModel, type TableModel } from "./fields";
import { DescribeExternalSchema } from "./external-schema";
import {
  BuildSchemaPlan,
  type IndexRefusal,
  ServesCrossInstance,
  type TablePlan,
} from "./plan";
import { Assert } from "./guards";

/** Told the name a `CROSS_INSTANCE` read scans a table by. */
export type CrossInstanceScanNotice = (indexId: string) => void;

type TableScanNotices = Record<string, CrossInstanceScanNotice>;

const definitions = new Map<string, SchemaDefinition>();
const schemaModels = new Map<string, SchemaModel>();
const schemaPlans = new Map<string, ReadonlyMap<string, TablePlan>>();
const scanNotices = new Map<string, TableScanNotices>();
const ready = new Map<string, Promise<void>>();
const indexing = new Map<string, Promise<IndexPhaseEnd>>();
const uniqueGates = new Map<string, Promise<UniqueGate>>();

/** A registration that has not converged: its definition, and the pool it started on. */
interface Unconverged {
  readonly schema: SchemaDefinition;
  readonly generation: number | undefined;
  /** Set once the registration failed for want of a connection to the database. */
  wasUnreachable?: boolean;
}

/** Whether a failure, or what caused it, is a connection that could not be had or that ended. */
function IsUnreachable(failure: Error): boolean {
  return (
    IsUnacquired(failure) ||
    GetDialect().ddl.failure(failure) === "disconnected" ||
    (failure.cause instanceof Error && IsUnreachable(failure.cause))
  );
}

/**
 * The registrations still converging, failed, or whose index phase a disconnect stopped, by schema
 * id.
 */
const unconverged = new Map<string, Unconverged>();

function UnservedScanWarning(
  schemaId: string,
  tableId: string,
  indexId: string,
): string {
  return `A CROSS_INSTANCE query on '${schemaId}.${tableId}' scans index '${indexId}', which is not declared crossInstance: its physical index leads with the instance, so the query stays correct but may be slow. Set crossInstance: true on the index to keep such queries fast`;
}

function RefusedIndexWarning(schemaId: string, refusal: IndexRefusal): string {
  return `Index '${refusal.index}' on '${schemaId}.${refusal.table}' is not built: ${refusal.reason}. Queries stay correct without it`;
}

/** The declared indexes of a table no unprefixed physical index backs. */
function UnservedIndexes(
  table: TableDefinition,
  model: TableModel,
): Set<string> {
  const dialect = GetDialect();
  const indexes = Object.entries(table.indexes ?? {});
  const unserved = indexes.filter(
    ([indexId, index]) => !ServesCrossInstance(indexId, index, model, dialect),
  );
  return new Set(unserved.map(([indexId]) => indexId));
}

/**
 * Warns, once per index per registration, that a `CROSS_INSTANCE` read scans a declared index no
 * unprefixed physical index backs. The set is computed once, so the read pays one lookup; a name
 * that is not a declared index is a plain field, and never warns.
 */
function ScanNotice(
  schemaId: string,
  tableId: string,
  unserved: Set<string>,
): CrossInstanceScanNotice {
  return (indexId) => {
    if (unserved.delete(indexId)) {
      Logger.Warn(UnservedScanWarning(schemaId, tableId, indexId));
    }
  };
}

function SchemaScanNotices(
  schemaId: string,
  schema: SchemaDefinition,
  model: SchemaModel,
) {
  const notices: TableScanNotices = {};
  for (const [tableId, table] of Object.entries(schema)) {
    notices[tableId] = ScanNotice(
      schemaId,
      tableId,
      UnservedIndexes(table, model[tableId]),
    );
  }
  return notices;
}

/** An external table has no instances to scan across, so nothing ever warns about one. */
const NO_SCAN_NOTICE: CrossInstanceScanNotice = () => undefined;

/**
 * An external relation's plan: its name as the declaration spells it, and no column, key column or
 * index the adapter would create, since it creates none.
 */
function ExternalPlan(schemaId: string, tableId: string): TablePlan {
  return {
    schemaId,
    tableId,
    table: tableId,
    columns: [],
    keyColumns: [],
    valueKeys: [],
    elementColumns: [],
    indexes: [],
  };
}

/** Records what registration read of each declared relation in the client's catalog. */
function RecordExternal(schemaId: string, described: SchemaModel) {
  const tableIds = Object.keys(described);
  schemaModels.set(schemaId, described);
  schemaPlans.set(
    schemaId,
    new Map(
      tableIds.map((tableId) => [tableId, ExternalPlan(schemaId, tableId)]),
    ),
  );
  scanNotices.set(
    schemaId,
    Object.fromEntries(tableIds.map((tableId) => [tableId, NO_SCAN_NOTICE])),
  );
}

/** Forgets a registration that has converged, unless a later registration of the id replaced it. */
function Converged(schemaId: string, registration: Unconverged): void {
  if (unconverged.get(schemaId) === registration) {
    unconverged.delete(schemaId);
  }
}

/**
 * Parses the schema, plans its tables and converges them; the secondary indexes then converge in
 * the background, tracked in `indexing`, so the readiness gate never waits on an index build. An
 * index the engine cannot build is reported once and left out; every other refusal fails the
 * registration with its reason. The registration has converged once its index phase has ended
 * without a disconnect stopping it.
 *
 * A registration that a later one replaced meanwhile converges nothing, and settles as the later one
 * does: the queries waiting for it read the current shape, and may find none of its tables before then.
 */
async function initialize(
  schemaId: string,
  schema: SchemaDefinition,
  registration: Unconverged,
) {
  const model = ParseSchema(schemaId, schema, () => GetDialect().names);
  const isCurrent = () => unconverged.get(schemaId) === registration;
  if (IsExternal()) {
    const described = await DescribeExternalSchema(
      GetDialect(),
      schemaId,
      schema,
      model,
    );
    if (!isCurrent()) {
      return WaitForSchemaReady(schemaId);
    }
    RecordExternal(schemaId, described);
    Converged(schemaId, registration);
    return;
  }
  const planned = BuildSchemaPlan(schemaId, schema, model, {
    prefix: GetSchemaPrefix(),
    dialect: GetDialect(),
  });
  for (const refusal of planned.refusals) {
    Logger.Warn(RefusedIndexWarning(schemaId, refusal));
  }
  schemaModels.set(schemaId, model);
  schemaPlans.set(
    schemaId,
    new Map(planned.tables.map((plan) => [plan.tableId, plan])),
  );
  scanNotices.set(schemaId, SchemaScanNotices(schemaId, schema, model));
  const { migrations } = GetOptions();
  await ConvergeTables(schemaId, planned.tables, migrations, isCurrent);
  if (!isCurrent()) {
    return WaitForSchemaReady(schemaId);
  }
  SupersedeIndexBuilds(schemaId);
  const phase = BuildIndexes(schemaId, planned.tables);
  indexing.set(schemaId, phase.done);
  uniqueGates.set(schemaId, phase.unique);
  void phase.done.then((end) => {
    if (end !== "stopped") {
      Converged(schemaId, registration);
    }
  });
}

/**
 * Implementation of the `Schemas` registering proxy.
 *
 * Registration is driven by a consumer's module import side effect and is not
 * awaited by the caller, so the resulting promise is tracked here and awaited by
 * the query path through {@link WaitForSchemaReady}. A failed registration keeps
 * its rejected promise so the gate rethrows that failure rather than letting the
 * query path proceed against a schema that was never parsed.
 *
 * The definition is parsed before the database is touched, so a declaration the
 * parser rejects fails with its message without opening a connection.
 *
 * **A failed registration only rolls back state it still owns.** Registration is fire-and-forget
 * and re-registering an id is legal, so a slow failure can settle *after* a later registration of
 * the same id has already succeeded and installed its own definition, shape and gate; deleting
 * unconditionally there would wipe the live schema.
 *
 * **A registration the database could not be reached for is tried again.** The next call to
 * {@link WaitForSchemaReady} registers it anew, and every call made while that runs waits for it.
 * Any other failure stands.
 *
 * **A registration outlives the pool it started on.** Until it converges, its index phase
 * included, it stays in {@link unconverged} with the pool it started on, and once another pool is
 * open {@link WaitForSchemaReady} registers it again there, whether the first run failed, still
 * waits on a connection the old pool ended, or had its index phase stopped by the disconnect.
 * Convergence plans every step from the catalog and runs one at a time per schema, so the second
 * run finishes whatever the first left.
 */
export const Schemas = {
  register(schemaId: string, schema: SchemaDefinition) {
    definitions.set(schemaId, schema);
    const registration: Unconverged = { schema, generation: PoolGeneration() };
    unconverged.set(schemaId, registration);
    const pending: Promise<void> = initialize(
      schemaId,
      schema,
      registration,
    ).catch((err: unknown) => {
      registration.wasUnreachable =
        PoolGeneration() !== undefined &&
        err instanceof Error &&
        IsUnreachable(err);
      if (ready.get(schemaId) === pending) {
        definitions.delete(schemaId);
        schemaModels.delete(schemaId);
        schemaPlans.delete(schemaId);
        scanNotices.delete(schemaId);
        uniqueGates.delete(schemaId);
      }
      throw err;
    });
    ready.set(schemaId, pending);
    pending.catch(() => {});
    return pending;
  },
  unregister(schemaId: string) {
    definitions.delete(schemaId);
    schemaModels.delete(schemaId);
    schemaPlans.delete(schemaId);
    scanNotices.delete(schemaId);
    ready.delete(schemaId);
    indexing.delete(schemaId);
    uniqueGates.delete(schemaId);
    unconverged.delete(schemaId);
    void StopSchemaIndexBuilds(schemaId);
  },
};

function UnregisteredWhileWaiting(schemaId: string): string {
  return `Write refused: schema '${schemaId}' was unregistered while the write waited for its unique indexes`;
}

function MissingSchema(schemaId: string): string {
  return `Unknown schema '${schemaId}'`;
}

function MissingTable(schemaId: string, tableId: string): string {
  return `Unknown table '${schemaId}.${tableId}'`;
}

/**
 * Settles once the schema's registration has, and rethrows its failure. A registration that could
 * not reach the database, or has not converged on a pool since ended, is registered again here on
 * the pool now open; while none is open, its outcome stands.
 */
export function WaitForSchemaReady(schemaId: string): Promise<void> {
  const stale = unconverged.get(schemaId);
  const open = PoolGeneration();
  if (
    stale &&
    open !== undefined &&
    (stale.wasUnreachable || stale.generation !== open)
  ) {
    return Schemas.register(schemaId, stale.schema);
  }
  return ready.get(schemaId) ?? Promise.resolve();
}

/**
 * Settles once every registration started so far has settled, whether it succeeded or failed. One
 * that has not converged runs again on whatever pool next serves its schema, so a caller about to
 * reconnect under other credentials waits for this first.
 */
export async function SettleRegistrations(): Promise<void> {
  await Promise.allSettled(ready.values());
}

export function GetSchema(schemaId: string): SchemaDefinition {
  const schema = definitions.get(schemaId);
  Assert(schema, () => MissingSchema(schemaId));
  return schema;
}

export function GetTable(schemaId: string, tableId: string): TableDefinition {
  const schema = GetSchema(schemaId);
  if (Object.hasOwn(schema, tableId)) {
    return schema[tableId];
  }
  return assert.fail(MissingTable(schemaId, tableId));
}

export function GetTableModel(schemaId: string, tableId: string): TableModel {
  const model = schemaModels.get(schemaId);
  Assert(model, () => MissingSchema(schemaId));
  if (Object.hasOwn(model, tableId)) {
    return model[tableId];
  }
  return assert.fail(MissingTable(schemaId, tableId));
}

/** The physical plan of a registered table: its name, columns, key columns and indexes. */
export function GetTablePlan(schemaId: string, tableId: string): TablePlan {
  const plans = schemaPlans.get(schemaId);
  Assert(plans, () => MissingSchema(schemaId));
  const plan = plans.get(tableId);
  Assert(plan, () => MissingTable(schemaId, tableId));
  return plan;
}

export function GetTableNames(schemaId: string): string[] {
  return Object.keys(GetSchema(schemaId));
}

/**
 * Resolves an index by name, falling back to treating the name as a bare field.
 *
 * The contract allows `getAll`/`between`/`orderBy` to name an undeclared field,
 * which must still resolve to a usable predicate. A definition that declares no
 * indexes at all reads as an empty set rather than as nothing.
 */
export function GetIndex(
  schemaId: string,
  tableId: string,
  indexId: string,
  onlyIndex?: boolean,
): IndexDefinition {
  const indexes = GetTable(schemaId, tableId).indexes ?? {};
  if (Object.hasOwn(indexes, indexId)) {
    return indexes[indexId];
  }
  Assert(
    !onlyIndex,
    () => `Unknown index '${indexId}' on '${schemaId}.${tableId}'`,
  );
  return { fields: [indexId] };
}

/** The notice a table's `CROSS_INSTANCE` scans report to, built once at registration. */
export function GetCrossInstanceScanNotice(
  schemaId: string,
  tableId: string,
): CrossInstanceScanNotice {
  const notices = scanNotices.get(schemaId);
  Assert(notices, () => MissingSchema(schemaId));
  if (Object.hasOwn(notices, tableId)) {
    return notices[tableId];
  }
  return assert.fail(MissingTable(schemaId, tableId));
}

/**
 * Settles once the schema is ready and every index phase this process started for it has settled,
 * whatever their outcome: a later registration's phase runs after the earlier one, so waiting for
 * the latest waits for both. Nothing in the query path awaits it; it is how a caller observes the
 * phase.
 */
export async function WaitForIndexes(schemaId: string): Promise<void> {
  await WaitForSchemaReady(schemaId);
  await indexing.get(schemaId);
}

/**
 * Settles once a write to the schema can rely on its unique indexes: at once for a schema that
 * declares none, as soon as the catalog holds every one it declares, and otherwise once its
 * background index phase's first pass has ended.
 *
 * Reads never wait for the index phase, since an index only changes how fast they run. A unique
 * index changes what a write may store, so a write that ran before it is built could store the
 * duplicate it exists to refuse; writes to such a schema wait instead. The phase waits for any other
 * process's phase on the schema, so they wait for whichever process builds the index.
 *
 * Answers the unique indexes the latest phase left unbuilt, as it finds them now: those the server
 * refused stay unbuilt until a later registration's phase builds them, and those a lock or a failed
 * attempt held off until the phase builds them itself. A write whose schema registers again while it waits waits
 * for that registration's gate instead; one whose schema is unregistered meanwhile is refused.
 */
export async function WaitForUniqueIndexes(
  schemaId: string,
): Promise<readonly UnbuiltUniqueIndex[]> {
  for (;;) {
    const settled = WaitForSchemaReady(schemaId);
    const registration = ready.get(schemaId);
    await settled;
    try {
      const gate = await uniqueGates.get(schemaId);
      if (ready.get(schemaId) === registration) {
        return gate?.unbuilt ?? [];
      }
    } catch (err) {
      if (ready.get(schemaId) === registration) {
        throw err;
      }
    }
    Assert(definitions.has(schemaId), () => UnregisteredWhileWaiting(schemaId));
  }
}
