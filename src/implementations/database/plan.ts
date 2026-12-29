import type {
  IndexDefinition,
  SchemaDefinition,
  TableDefinition,
} from "@antelopejs/interface-database/schema";

import type { Dialect, NamingSyntax, TableName } from "../../dialect";
import type { KeyLimits } from "../../dialect/names";
import type { SqlType } from "./types";
import { ExpressionKeyParts } from "./expression-keys";
import {
  ColumnKeyParts,
  type KeyColumn,
  KeyColumnsOf,
  type KeyPart,
  type ValueKey,
} from "./paths";
import { PhysicalOrder, type SchemaModel, type TableModel } from "./fields";
import {
  EXTRA_COLUMN,
  ID_COLUMN,
  INSTANCE_COLUMN,
  MAX_INSTANCE_ID_CHARS,
  MAX_KEY_CHARS,
} from "./utils";

/** One stored column, by the role it plays in a row. Key columns are planned apart, in {@link TablePlan.keyColumns}. */
export type ColumnPlan =
  | {
      readonly role: "id" | "instance";
      readonly name: string;
      readonly chars: number;
    }
  | { readonly role: "extra"; readonly name: string }
  | {
      readonly role: "declared";
      readonly name: string;
      readonly field: string;
      readonly type: SqlType;
    };

/** A column that stores a declared field. */
export type DeclaredColumn = Extract<ColumnPlan, { role: "declared" }>;

/**
 * One physical index. `parts` is the key in order, `_instance` first on the index of every
 * declaration but one over a list's elements, which holds it last: MySQL reads an index that starts
 * with `_instance` for every row of the instance, and an empty list has no entry in it. The
 * unprefixed twin of a `crossInstance` declaration is never unique, since rows of different instances
 * may share a key. `signature` is stored with the index and changes whenever
 * anything the index is built from changes.
 */
export interface IndexPlan {
  readonly id: string;
  readonly name: string;
  readonly unique: boolean;
  readonly parts: readonly KeyPart[];
  readonly signature: string;
}

/** The whole physical description of one table, a pure function of its declaration. */
export interface TablePlan extends TableName {
  readonly schemaId: string;
  readonly tableId: string;
  readonly columns: readonly ColumnPlan[];
  readonly keyColumns: readonly KeyColumn[];
  /** The value keys the indexes key on, through which a typed read of a value of no declared type is served. */
  readonly valueKeys: readonly ValueKey[];
  /** The columns the multi-valued indexes are built over, where a membership test can be served by one. */
  readonly elementColumns: readonly string[];
  readonly indexes: readonly IndexPlan[];
}

/** A declared index the engine cannot build, reported once at registration; the table works without it. */
export interface IndexRefusal {
  readonly table: string;
  readonly index: string;
  readonly reason: string;
}

export interface PlannedTable {
  readonly plan: TablePlan;
  readonly refusals: readonly IndexRefusal[];
}

export interface SchemaPlan {
  readonly tables: readonly TablePlan[];
  readonly refusals: readonly IndexRefusal[];
}

/** What a plan depends on beyond the declaration: the table prefix, and the engine's names and limits. */
export interface PlanContext {
  readonly prefix: string;
  readonly dialect: Dialect;
}

const SIGNATURE_PREFIX = "antelopejs:1";
const UNIQUE_MARKER = "unique:";
const BTREE = "btree";

/** The limits of an engine whose keys hold any text, which none of its statements state. */
const UNSTATED_LIMITS: KeyLimits = {
  id: MAX_KEY_CHARS,
  instance: MAX_INSTANCE_ID_CHARS,
};

function LimitsOf({ names }: Dialect): KeyLimits {
  return names.limits ?? UNSTATED_LIMITS;
}

const EXTRA_PLAN: ColumnPlan = { role: "extra", name: EXTRA_COLUMN };
const INSTANCE_PART: KeyPart = { kind: "instance", column: INSTANCE_COLUMN };

/**
 * The fields an index keys on, in order — the name itself when the definition declares none, so
 * the DDL that creates the index and the reader that sorts by it expand it the same way.
 */
export function IndexFields(indexId: string, index: IndexDefinition): string[] {
  const declared = index.fields ?? [];
  return declared.length > 0 ? declared : [indexId];
}

/**
 * Whether a physical index keyed without `_instance` backs this declared index: the unprefixed twin
 * the declaration asks for, or an index over a field's elements where the engine keys those alone.
 */
export function ServesCrossInstance(
  indexId: string,
  index: IndexDefinition,
  model: TableModel,
  { indexes }: Dialect,
): boolean {
  return (
    index.crossInstance === true ||
    (!indexes.elements.scoped &&
      ElementPartOf(IndexFields(indexId, index), index, model, indexes) !==
        undefined)
  );
}

/** The physical column a key part leads with, where it leads with one rather than an expression. */
function PartColumn(part: KeyPart): string | undefined {
  switch (part.kind) {
    case "key":
      return part.key.name;
    case "value":
      return part.key.text.name;
    case "expression":
      return undefined;
    default:
      return part.column;
  }
}

/**
 * The columns an index can look a row up by within an instance: `_id`, which the primary key holds
 * after `_instance`, and the first part each declared index has after it.
 */
export function InstanceLookupColumns(plan: TablePlan): string[] {
  const following = plan.indexes.flatMap((index) => {
    const part = index.parts.find((one) => one.kind !== "instance");
    const column = part && PartColumn(part);
    return column === undefined ? [] : [column];
  });
  return [ID_COLUMN, ...following];
}

function PhysicalIndex(
  { elements, signed }: Dialect["indexes"],
  id: string,
  name: string,
  parts: readonly KeyPart[],
  unique = false,
): IndexPlan {
  const method = parts.some((part) => part.kind === "elements")
    ? elements.method
    : BTREE;
  const marker = unique ? UNIQUE_MARKER : "";
  return {
    id,
    name,
    unique,
    parts,
    signature: `${SIGNATURE_PREFIX}:${method}:${marker}${parts.map(signed).join(",")}`,
  };
}

type ElementPart = Extract<KeyPart, { kind: "elements" }>;

/**
 * The elements of the one declared field a `multi` index keys on, as its key part, where the engine
 * can key the elements of a field of its type. Any other field is keyed whole.
 */
function ElementPartOf(
  fields: readonly string[],
  index: IndexDefinition,
  model: TableModel,
  { elements }: Dialect["indexes"],
): ElementPart | undefined {
  const [field] = fields;
  if (
    index.multi !== true ||
    fields.length !== 1 ||
    !Object.hasOwn(model.fields, field)
  ) {
    return undefined;
  }
  const { column, type } = model.fields[field];
  return elements.keys(type)
    ? { kind: "elements", field, column, type }
    : undefined;
}

interface PlannedIndex {
  readonly indexes: readonly IndexPlan[];
  readonly refusal?: string;
}

/** The columns a key part takes in a physical index: two for a value key, one for any other. */
function KeyColumnCount(part: KeyPart): number {
  return Math.max(1, KeyColumnsOf(part).length);
}

/**
 * Why the engine cannot build an index over `parts`, or nothing when it can: past its limit on the
 * columns of one index, which a value key reaches twice as fast as any other part.
 */
function TooManyKeyColumns(
  parts: readonly KeyPart[],
  unique: boolean,
  { maxColumns }: Dialect["indexes"],
): string | undefined {
  const columns = parts.reduce((sum, part) => sum + KeyColumnCount(part), 0);
  if (columns <= maxColumns) {
    return undefined;
  }
  const remedy = parts.some((part) => part.kind === "value")
    ? "since a field of no declared type takes two; declare the type of some of its fields, or index fewer"
    : "so index fewer fields";
  const reason = `it needs ${columns} key columns with the instance, past the ${maxColumns} the engine allows in one index, ${remedy}`;
  return unique
    ? `${reason}. Until then nothing refuses a duplicate of its key`
    : reason;
}

/** The key parts of a btree index over `fields`, `_instance` excluded, as the engine keys an index. */
function KeyParts(
  indexId: string,
  fields: readonly string[],
  unique: boolean,
  model: TableModel,
  dialect: Dialect,
): KeyPart[] {
  const { keyColumns } = dialect.sql.json;
  return keyColumns
    ? ColumnKeyParts(indexId, fields, unique, model, {
        syntax: keyColumns,
        limits: LimitsOf(dialect),
      })
    : ExpressionKeyParts(dialect, indexId, fields, model);
}

function PlanIndex(
  { table, tableId }: { readonly table: TableName; readonly tableId: string },
  indexId: string,
  index: IndexDefinition,
  model: TableModel,
  dialect: Dialect,
): PlannedIndex {
  const { names, indexes } = dialect;
  const fields = IndexFields(indexId, index);
  const unique = index.unique === true;
  const elements = ElementPartOf(fields, index, model, indexes);
  if (elements && unique) {
    throw new Error(
      `Index '${indexId}' on table '${tableId}' is unique and multi over an array field, whose elements ${dialect.name} cannot hold unique; drop one of the two flags`,
    );
  }
  if (elements && !indexes.elements.supported) {
    return {
      indexes: [],
      refusal: `this engine has no multi-valued index for the elements of '${elements.field}'`,
    };
  }
  const parts = elements
    ? [elements]
    : KeyParts(indexId, fields, unique, model, dialect);
  const refusal = TooManyKeyColumns([INSTANCE_PART, ...parts], unique, indexes);
  if (refusal !== undefined) {
    return { indexes: [], refusal };
  }
  const name = names.index(table, tableId, indexId);
  if (elements && !indexes.elements.scoped) {
    return { indexes: [PhysicalIndex(indexes, indexId, name, parts)] };
  }
  const scoped = PhysicalIndex(
    indexes,
    indexId,
    name,
    elements ? [...parts, INSTANCE_PART] : [INSTANCE_PART, ...parts],
    unique,
  );
  if (index.crossInstance !== true) {
    return { indexes: [scoped] };
  }
  const twin = PhysicalIndex(
    indexes,
    indexId,
    names.twin(table, tableId, indexId),
    parts,
  );
  return { indexes: [scoped, twin] };
}

function DistinctKeyColumns(indexes: readonly IndexPlan[]): KeyColumn[] {
  const byName = new Map<string, KeyColumn>();
  for (const key of indexes
    .flatMap((index) => index.parts)
    .flatMap(KeyColumnsOf)) {
    byName.set(key.name, key);
  }
  return [...byName.values()];
}

function DistinctValueKeys(indexes: readonly IndexPlan[]): ValueKey[] {
  const byText = new Map<string, ValueKey>();
  for (const part of indexes.flatMap((index) => index.parts)) {
    if (part.kind === "value") {
      byText.set(part.key.text.name, part.key);
    }
  }
  return [...byText.values()];
}

function ElementColumns(indexes: readonly IndexPlan[]): string[] {
  const columns = indexes
    .flatMap((index) => index.parts)
    .flatMap((part) => (part.kind === "elements" ? [part.column] : []));
  return [...new Set(columns)];
}

/** The refusal of a name that two parts of a schema would both take. */
export function ClaimedTwice(
  name: string,
  owner: string,
  claimant: string,
): Error {
  return new Error(
    `The physical name '${name}' is claimed by both ${owner} and ${claimant}; rename one`,
  );
}

/** Refuses two names the engine would read as one. */
function AssertDistinct(
  names: NamingSyntax,
  claims: readonly (readonly [string, string])[],
): void {
  const owners = new Map<string, string>();
  for (const [name, claimant] of claims) {
    const folded = names.fold(name);
    const owner = owners.get(folded);
    if (owner !== undefined) {
      throw ClaimedTwice(name, owner, claimant);
    }
    owners.set(folded, claimant);
  }
}

/**
 * Rejects a table whose columns, or whose indexes, do not all get distinct names: a key column
 * named like a declared column, or two index ids that differ only in case or in their cut tail.
 */
function AssertDistinctNames(names: NamingSyntax, plan: TablePlan): void {
  AssertDistinct(names, [
    ...plan.columns.map(
      (column) => [column.name, `column '${column.name}'`] as const,
    ),
    ...plan.keyColumns.map(
      (key) => [key.name, `the key column of '${key.source}'`] as const,
    ),
  ]);
  AssertDistinct(
    names,
    plan.indexes.map(
      (index) =>
        [index.name, `index '${index.id}' on table '${plan.tableId}'`] as const,
    ),
  );
}

/**
 * Plans one table: its stored columns in physical order, its indexes, and the key columns those
 * indexes need. Pure, so a plan is tested without a server.
 */
export function BuildTablePlan(
  schemaId: string,
  tableId: string,
  definition: TableDefinition,
  model: TableModel,
  { prefix, dialect }: PlanContext,
): PlannedTable {
  const declared: ColumnPlan[] = Object.entries(model.fields).map(
    ([field, spec]) => ({
      role: "declared",
      name: spec.column,
      field,
      type: spec.type,
    }),
  );
  const table = dialect.names.table(prefix, schemaId, tableId);
  const limits = LimitsOf(dialect);
  const refusals: IndexRefusal[] = [];
  const indexes = Object.entries(definition.indexes ?? {}).flatMap(
    ([indexId, index]) => {
      const planned = PlanIndex(
        { table, tableId },
        indexId,
        index,
        model,
        dialect,
      );
      if (planned.refusal !== undefined) {
        refusals.push({
          table: tableId,
          index: indexId,
          reason: planned.refusal,
        });
      }
      return planned.indexes;
    },
  );
  const plan: TablePlan = {
    schemaId,
    tableId,
    ...table,
    columns: PhysicalOrder(
      { role: "id", name: ID_COLUMN, chars: limits.id },
      { role: "instance", name: INSTANCE_COLUMN, chars: limits.instance },
      declared,
      EXTRA_PLAN,
    ),
    keyColumns: DistinctKeyColumns(indexes),
    valueKeys: DistinctValueKeys(indexes),
    elementColumns: ElementColumns(indexes),
    indexes,
  };
  AssertDistinctNames(dialect.names, plan);
  return { plan, refusals };
}

/**
 * The names a schema's tables claim beside each other: their own, and those of their indexes where
 * the engine keeps both in one namespace, each index's replacement included.
 */
function SchemaClaims(
  { replacement }: NamingSyntax,
  tables: readonly TablePlan[],
): (readonly [string, string])[] {
  return tables.flatMap((plan) => [
    [plan.table, `table '${plan.tableId}'`] as const,
    ...(replacement
      ? plan.indexes.flatMap((index) => {
          const claimant = `index '${index.id}' on table '${plan.tableId}'`;
          return [
            [index.name, claimant] as const,
            [replacement(index.name), `the rebuild of ${claimant}`] as const,
          ];
        })
      : []),
  ]);
}

/**
 * Turns a whole registered schema into the plans of its tables. Pure, and the only supported way
 * to build them: every table is checked for distinct names, and the tables against each other,
 * since the schema id and table id may share one table name, and the indexes one namespace.
 */
export function BuildSchemaPlan(
  schemaId: string,
  schema: SchemaDefinition,
  model: SchemaModel,
  context: PlanContext,
): SchemaPlan {
  const built = Object.entries(schema).map(([tableId, definition]) =>
    BuildTablePlan(schemaId, tableId, definition, model[tableId], context),
  );
  const tables = built.map(({ plan }) => plan);
  const { names } = context.dialect;
  AssertDistinct(names, SchemaClaims(names, tables));
  return { tables, refusals: built.flatMap(({ refusals }) => refusals) };
}
