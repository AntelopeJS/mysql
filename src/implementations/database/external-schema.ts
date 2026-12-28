import type {
  SchemaDefinition,
  TableDefinition,
} from "@antelopejs/interface-database/schema";

import { Logger } from "../../logger";
import type { Dialect } from "../../dialect";
import type { CatalogColumn } from "../../dialect/external";
import { IndexFields } from "./plan";
import { ID_COLUMN } from "./utils";
import { type CatalogRelation, ReadRelations } from "./external-catalog";
import {
  type ColumnDescriptor,
  Describe,
  DescribeKeyColumns,
} from "./external-types";
import type { ExternalRelation, SchemaModel, TableModel } from "./fields";

/** One declared table on its way to a shape: its names, its declaration and what it parsed to. */
interface DeclaredTable {
  dialect: Dialect;
  schemaId: string;
  tableId: string;
  table: TableDefinition;
  parsed: TableModel;
}

function PathOf(declared: DeclaredTable): string {
  return `${declared.schemaId}.${declared.tableId}`;
}

function NativeName(declared: DeclaredTable): string {
  const { spelling } = declared.dialect;
  return `${spelling.identifier(declared.schemaId)}.${spelling.identifier(declared.tableId)}`;
}

function MissingRelation(declared: DeclaredTable): Error {
  return new Error(
    `Table '${PathOf(declared)}' reads ${NativeName(declared)}, which the database does not have, or which the connected account cannot see`,
  );
}

function UnreadableRelation(declared: DeclaredTable): Error {
  return new Error(
    `Table '${PathOf(declared)}' reads ${NativeName(declared)}, which the connected account cannot SELECT from as a whole`,
  );
}

function MissingColumn(declared: DeclaredTable, field: string): Error {
  return new Error(
    `Field '${PathOf(declared)}.${field}' reads column ${declared.dialect.spelling.identifier(field)}, which ${NativeName(declared)} does not have`,
  );
}

function KeylessAlias(declared: DeclaredTable): Error {
  return new Error(
    `Field '${PathOf(declared)}.${ID_COLUMN}' aliases the relation's key, but ${NativeName(declared)} has no primary key and no unique index over NOT NULL columns; remove it`,
  );
}

function Readable(
  declared: DeclaredTable,
  relation: CatalogRelation | undefined,
): CatalogRelation {
  if (!relation) {
    throw MissingRelation(declared);
  }
  if (!relation.row.readable) {
    throw UnreadableRelation(declared);
  }
  return relation;
}

function ColumnsByName(relation: CatalogRelation): Map<string, CatalogColumn> {
  return new Map(relation.columns.map((column) => [column.name, column]));
}

function WarnLossy(
  declared: DeclaredTable,
  descriptor: ColumnDescriptor,
): void {
  if (descriptor.lossy) {
    Logger.Warn(
      `Field '${PathOf(declared)}.${descriptor.field}' over ${descriptor.native} is read lossily: ${descriptor.lossy}`,
    );
  }
}

function DescribeFields(
  declared: DeclaredTable,
  columns: Map<string, CatalogColumn>,
): TableModel["fields"] {
  const fields: TableModel["fields"] = {};
  for (const [name, spec] of Object.entries(declared.parsed.fields)) {
    const column = columns.get(name);
    if (!column) {
      throw MissingColumn(declared, name);
    }
    const native = Describe(
      declared.dialect,
      name,
      spec.type,
      column,
      `${PathOf(declared)}.${name}`,
    );
    WarnLossy(declared, native);
    fields[name] = { ...spec, column: name, native };
  }
  return fields;
}

function ReportKeyless(declared: DeclaredTable): void {
  Logger.Info(
    `${NativeName(declared)} has no primary key and no unique index over NOT NULL columns usable as one, so the rows of '${PathOf(declared)}' answer no ${ID_COLUMN}: it can be queried, but not read by key`,
  );
}

/** Refuses `_id` on a relation with no key, and reports one that does not declare it. */
function AssertNoAlias(declared: DeclaredTable): void {
  if (Object.hasOwn(declared.table.fields ?? {}, ID_COLUMN)) {
    throw KeylessAlias(declared);
  }
  ReportKeyless(declared);
}

/** What the catalog says of a relation's rows as a whole: how they are told apart, found and inserted. */
export function KeyAndIndexes(
  dialect: Dialect,
  relation: CatalogRelation,
  columns: ReadonlyMap<string, CatalogColumn>,
): Omit<ExternalRelation, "schema" | "table" | "label"> {
  return {
    key: DescribeKeyColumns(dialect, relation.key, columns),
    lookupColumns: relation.indexes.map(([leading]) => leading),
    uniqueColumns: relation.uniqueColumns,
    insertsTogether: relation.row.insertsTogether,
  };
}

/** The columns a declared index names, with `_id` standing for the key's own columns. */
function IndexColumnNames(
  fields: string[],
  key: readonly string[],
): readonly string[] {
  return fields.flatMap((field) => (field === ID_COLUMN ? key : [field]));
}

function Serves(served: readonly string[], wanted: readonly string[]): boolean {
  return wanted.every((column, position) => served[position] === column);
}

/**
 * Warns, once per registration, about each declared index no index of the database leads with:
 * the declaration creates nothing in external mode, so queries over it stay correct and may be slow.
 */
function WarnUnservedIndexes(
  declared: DeclaredTable,
  relation: CatalogRelation,
): void {
  for (const [indexId, index] of Object.entries(declared.table.indexes ?? {})) {
    const wanted = IndexColumnNames(
      IndexFields(indexId, index),
      relation.key ?? [],
    );
    if (!relation.indexes.some((served) => Serves(served, wanted))) {
      Logger.Warn(
        `Index '${indexId}' on '${PathOf(declared)}' is declared, but no index of ${NativeName(declared)} leads with (${wanted.join(", ")}): queries by it stay correct, and may be slow`,
      );
    }
  }
}

function DescribeTable(
  declared: DeclaredTable,
  found: CatalogRelation | undefined,
): TableModel {
  const relation = Readable(declared, found);
  const columns = ColumnsByName(relation);
  const fields = DescribeFields(declared, columns);
  const external: ExternalRelation = {
    schema: declared.schemaId,
    table: declared.tableId,
    label: NativeName(declared),
    ...KeyAndIndexes(declared.dialect, relation, columns),
  };
  if (!external.key) {
    AssertNoAlias(declared);
  }
  WarnUnservedIndexes(declared, relation);
  return { fields, external };
}

/**
 * Builds an external schema's shapes from the catalog, with no DDL: every table is a relation that
 * already exists, under the very names the declaration uses, and every declared field is read as
 * its column through the dialect's type policy. A table, column or type the database cannot honour
 * fails the whole registration with a message naming the first one, in the order of the declaration.
 */
export async function DescribeExternalSchema(
  dialect: Dialect,
  schemaId: string,
  schema: SchemaDefinition,
  parsed: SchemaModel,
): Promise<SchemaModel> {
  const tables = Object.entries(schema);
  const relations = await ReadRelations(
    tables.map(([tableId]) => ({ schema: schemaId, name: tableId })),
  );
  const models: SchemaModel = {};
  for (const [index, [tableId, table]] of tables.entries()) {
    models[tableId] = DescribeTable(
      { dialect, schemaId, tableId, table, parsed: parsed[tableId] },
      relations[index],
    );
  }
  return models;
}
