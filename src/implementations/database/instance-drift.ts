import type { SchemaDefinition } from "@antelopejs/interface-database/schema";

import { GetDialect, RegisterBeforeDisconnect } from "../../connection";
import type { InstanceDatabase } from "../../instance-databases";
import { type CatalogRelation, ReadRelations } from "./external-catalog";
import { KeyAndIndexes } from "./external-schema";
import { Describe } from "./external-types";
import type { ExternalRelation, TableModel } from "./fields";
import { GetSchema, GetTableModel, GetTableNames } from "./schema";

/** What an instance database holds of a registered schema. */
interface HeldSchema {
  /** What it holds otherwise than it was registered, or nothing. */
  readonly drift: string | undefined;
  /** Each table as its own catalog describes it there. */
  readonly models: ReadonlyMap<string, TableModel>;
}

/** One comparison of an instance database with a registered schema. */
interface Comparison {
  /** The definition it compared; a schema registered again is compared again. */
  readonly schema: SchemaDefinition;
  readonly held: Promise<HeldSchema>;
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
function RelationDrifts(
  model: TableModel,
  external: ExternalRelation,
  relation: CatalogRelation | undefined,
): string[] {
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
 * A registered relation with what the instance database may hold otherwise and still be read: the
 * defaults of its columns, whether they take NULL, and its indexes.
 */
function ModelThere(
  model: TableModel,
  external: ExternalRelation,
  relation: CatalogRelation,
): TableModel {
  const dialect = GetDialect();
  const columns = new Map(
    relation.columns.map((column) => [column.name, column]),
  );
  const fields = Object.entries(model.fields).map(([name, spec]) => {
    const column = columns.get(spec.column);
    return [
      name,
      column
        ? { ...spec, native: Describe(dialect, name, spec.type, column, name) }
        : spec,
    ] as const;
  });
  return {
    fields: Object.fromEntries(fields),
    external: {
      ...external,
      ...KeyAndIndexes(dialect, relation, columns),
    },
  };
}

/**
 * Reads what an instance database holds of a schema. It is refused where a declared relation, a
 * column, a native type or a key is not as registered: the declaration was checked against the
 * catalog of the database of `url`.
 */
async function Compare(
  target: InstanceDatabase,
  schemaId: string,
  named: (model: TableModel) => TableModel,
): Promise<HeldSchema> {
  const registered = GetTableNames(schemaId).flatMap((tableId) => {
    const model = named(GetTableModel(schemaId, tableId));
    const { external } = model;
    return external ? [{ tableId, model, external }] : [];
  });
  const relations = await ReadRelations(
    registered.map(({ external }) => ({
      schema: external.schema,
      name: external.table,
    })),
  );
  const drifts: string[] = [];
  const models = new Map<string, TableModel>();
  for (const [index, { tableId, model, external }] of registered.entries()) {
    const relation = relations[index];
    const found = RelationDrifts(model, external, relation);
    drifts.push(...found);
    if (relation && found.length === 0) {
      models.set(tableId, ModelThere(model, external, relation));
    }
  }
  const drift =
    drifts.length > 0
      ? `Instance '${target.instance}' reads database '${target.database}', which does not hold schema '${schemaId}' as it was registered: ${drifts.join("; ")}`
      : undefined;
  return { drift, models };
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
 * Settles once the instance's database is known to hold a schema as it was registered, and answers
 * the schema's tables as that database's own catalog describes them. Every
 * statement that arrives while the catalog is read shares that one reading, and the next one reads
 * it again where it could not be read. `idleMs` is how long a database found right stays trusted
 * with no statement on it.
 */
export async function HoldsSchema(
  target: InstanceDatabase,
  schemaId: string,
  named: (model: TableModel) => TableModel,
  idleMs: number,
): Promise<ReadonlyMap<string, TableModel>> {
  const key = JSON.stringify([target.database, schemaId]);
  const known = comparisons.get(key);
  const comparison =
    known && IsCurrent(known, schemaId, idleMs)
      ? known
      : {
          schema: GetSchema(schemaId),
          held: target.run(() => Compare(target, schemaId, named)),
          usedAt: Date.now(),
        };
  comparisons.set(key, comparison);
  comparison.usedAt = Date.now();
  try {
    const { drift, models } = await comparison.held;
    if (drift !== undefined) {
      comparison.driftedAt ??= Date.now();
      throw new Error(drift);
    }
    return models;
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
