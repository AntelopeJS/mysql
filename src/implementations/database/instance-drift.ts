import type { SchemaDefinition } from "@antelopejs/interface-database/schema";

import { RegisterBeforeDisconnect } from "../../connection";
import type { InstanceDatabase } from "../../instance-databases";
import { type CatalogRelation, ReadRelation } from "./external-catalog";
import type { ExternalRelation, TableModel } from "./fields";
import { GetSchema, GetTableModel, GetTableNames } from "./schema";

/** One comparison of an instance database with a registered schema. */
interface Comparison {
  /** The definition it compared; a schema registered again is compared again. */
  readonly schema: SchemaDefinition;
  /** What the database holds differently, or nothing. */
  readonly drift: Promise<string | undefined>;
  usedAt: number;
  driftedAt?: number;
}

/** How long a database found different stays refused before its catalog is read again. */
const DRIFT_RETRY_MS = 30_000;

const comparisons = new Map<string, Comparison>();

function KeyList(columns: readonly string[] | undefined): string {
  return columns ? `(${columns.join(", ")})` : "no key";
}

function ColumnDrifts(
  label: string,
  model: TableModel,
  relation: CatalogRelation,
): string[] {
  const columns = new Map(
    relation.columns.map((column) => [column.name, column]),
  );
  return Object.values(model.fields).flatMap(({ native: registered }) => {
    if (!registered) {
      return [];
    }
    const column = columns.get(registered.column);
    if (!column) {
      return [`${label} has no column '${registered.column}'`];
    }
    return column.native === registered.native
      ? []
      : [
          `${label}.${registered.column} is ${column.native}, where ${registered.native} was registered`,
        ];
  });
}

function KeyDrifts(
  external: ExternalRelation,
  relation: CatalogRelation,
): string[] {
  const registered = KeyList(external.key?.map((part) => part.column));
  const found = KeyList(relation.key);
  return registered === found
    ? []
    : [
        `${external.label} is keyed by ${found}, where ${registered} was registered`,
      ];
}

/** What one registered relation lacks, or holds differently, in the database statements now reach. */
async function RelationDrifts(
  model: TableModel,
  external: ExternalRelation,
): Promise<string[]> {
  const relation = await ReadRelation(external.schema, external.table);
  if (!relation) {
    return [`${external.label} does not exist`];
  }
  if (!relation.row.readable) {
    return [`${external.label} cannot be read by the connected account`];
  }
  return [
    ...ColumnDrifts(external.label, model, relation),
    ...KeyDrifts(external, relation),
  ];
}

/**
 * Why an instance database is refused where it does not hold a schema as it was registered: the
 * statements were built from the catalog of the database of `url`, and answer rightly only where
 * every declared relation, column, native type and key is the same.
 */
async function Compare(
  target: InstanceDatabase,
  schemaId: string,
  named: (model: TableModel) => TableModel,
): Promise<string | undefined> {
  const drifts: string[] = [];
  for (const tableId of GetTableNames(schemaId)) {
    const model = named(GetTableModel(schemaId, tableId));
    if (model.external) {
      drifts.push(...(await RelationDrifts(model, model.external)));
    }
  }
  return drifts.length > 0
    ? `Instance '${target.instance}' reads database '${target.database}', which does not hold schema '${schemaId}' as it was registered: ${drifts.join("; ")}`
    : undefined;
}

/** Whether a comparison still answers: one that found a drift for a while, any other until nothing used it for `idleMs`. */
function IsCurrent(
  { schema, driftedAt, usedAt }: Comparison,
  schemaId: string,
  idleMs: number,
): boolean {
  const since = Date.now() - (driftedAt ?? usedAt);
  return (
    schema === GetSchema(schemaId) &&
    since < (driftedAt === undefined ? idleMs : DRIFT_RETRY_MS)
  );
}

/**
 * Settles once the instance's database is known to hold a schema as it was registered. Every
 * statement that arrives while the catalog is read shares that one reading, and the next one reads
 * it again where it could not be read. `idleMs` is how long a database found right stays trusted
 * with no statement on it.
 */
export async function HoldsSchema(
  target: InstanceDatabase,
  schemaId: string,
  named: (model: TableModel) => TableModel,
  idleMs: number,
): Promise<void> {
  const key = JSON.stringify([target.database, schemaId]);
  const known = comparisons.get(key);
  const comparison =
    known && IsCurrent(known, schemaId, idleMs)
      ? known
      : {
          schema: GetSchema(schemaId),
          drift: target.run(() => Compare(target, schemaId, named)),
          usedAt: Date.now(),
        };
  comparisons.set(key, comparison);
  comparison.usedAt = Date.now();
  try {
    const drift = await comparison.drift;
    if (drift !== undefined) {
      comparison.driftedAt ??= Date.now();
      throw new Error(drift);
    }
  } catch (err) {
    if (comparison.driftedAt === undefined) {
      comparisons.delete(key);
    }
    throw err;
  }
}

RegisterBeforeDisconnect(() => {
  comparisons.clear();
});
