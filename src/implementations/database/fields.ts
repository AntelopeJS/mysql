import type {
  FieldType,
  SchemaDefinition,
  StringFieldType,
  TableDefinition,
} from "@antelopejs/interface-database/schema";

import { IsObject, IsString } from "./guards";
import type { ColumnDescriptor } from "./external-types";
import type { NamingSyntax } from "../../dialect";
import { ID_COLUMN, INSTANCE_COLUMN, RESERVED_COLUMNS } from "./utils";
import {
  ArrayOf,
  BOOL,
  FLOAT,
  JsonOf,
  type KeyTypes,
  OPAQUE,
  type SqlType,
  TEXT,
  TIMESTAMP,
} from "./types";

type IoTsCodec = Exclude<FieldType, StringFieldType>;

export interface ParsedField {
  type: SqlType;
  codec?: IoTsCodec;
}

interface FieldSpec {
  column: string;
  type: SqlType;
  codec?: IoTsCodec;
  /** How the column is read, present only on a field of an external relation. */
  native?: ColumnDescriptor;
}

/**
 * What an external relation adds to its shape: where it lives, verbatim, and the columns `_id`
 * aliases, in key order. No `key` means the relation has none, and its rows answer no `_id`.
 */
export interface ExternalRelation {
  schema: string;
  table: string;
  /** The relation as a message names it, quoted as the engine quotes it. */
  label: string;
  key?: ColumnDescriptor[];
  /** The columns an index of the relation leads with, by which it looks a row up. */
  lookupColumns: readonly string[];
  /** The columns whose values a unique index of the relation keeps apart, SQL NULL aside. */
  uniqueColumns: readonly string[];
  /** Whether one statement may insert several documents, as the catalog's relation tells. */
  insertsTogether?: boolean;
}

export interface TableModel {
  fields: Record<string, FieldSpec>;
  external?: ExternalRelation;
}

/**
 * The keys a row's document has of its own, in declaration order, which is not the column list.
 *
 * `_id` and `_instance` are prepended because neither is in `shape.fields` — the parser drops a
 * declaration of the first and refuses the second — and both are keys of the document all the
 * same. The names are logical rather than physical. The one owner of that expansion: the document
 * a row materializes into and the keys a write subtracts from an overflow document have to be the
 * same set, or a key is both stored in its column and left behind in `_extra`.
 *
 * `_instance` is a key a read *answers with* and never one a write assigns: it is what tells a
 * caller reading across instances which one each row came from.
 */
export function DocumentKeys(model: TableModel): string[] {
  return [ID_COLUMN, INSTANCE_COLUMN, ...Object.keys(model.fields)];
}

/**
 * The physical column order a row is stored in, given whatever the caller has for each part.
 *
 * The one owner of `[_id, _instance, …declared, _extra]`: the column definitions a table is
 * created with, the references a row-mode select list reads back, and the column list an insert
 * names all have to agree on both the set and the order. Generic so the same call assembles names,
 * compiled values and column plans; a fifth part is a compile error at every site.
 */
export function PhysicalOrder<T>(
  key: T,
  instance: T,
  declared: T[],
  extra: T,
): T[] {
  return [key, instance, ...declared, extra];
}

export interface SchemaModel {
  [tableId: string]: TableModel;
}

const SCALAR_TYPES = new Map<string, SqlType>([
  ["string", TEXT],
  ["number", FLOAT],
  ["boolean", BOOL],
  ["date", TIMESTAMP],
  ["object", OPAQUE],
  ["any", OPAQUE],
]);

const ARRAY_SUFFIX = "[]";
const SUPPORTED_TOKENS = [...SCALAR_TYPES.keys()].join(", ");

function IsCodec(
  value: Exclude<FieldType, string | StringFieldType[]>,
): value is IoTsCodec {
  return (
    "encode" in value &&
    typeof value.encode === "function" &&
    "decode" in value &&
    typeof value.decode === "function" &&
    "is" in value &&
    typeof value.is === "function"
  );
}

function UnsupportedFieldType(token: string, path: string): Error {
  return new Error(
    `Unsupported field type '${token}' for '${path}'. Supported: ${SUPPORTED_TOKENS}, optionally suffixed with [], a nested record, or an io-ts codec`,
  );
}

function ParseToken(token: string, path: string): SqlType {
  const normalized = token.trim().toLowerCase();
  if (normalized.endsWith(ARRAY_SUFFIX)) {
    return ArrayOf(ParseToken(normalized.slice(0, -ARRAY_SUFFIX.length), path));
  }
  const scalar = SCALAR_TYPES.get(normalized);
  if (!scalar) {
    throw UnsupportedFieldType(token, path);
  }
  return scalar;
}

function ParseKeyTypes(
  record: Record<string, StringFieldType>,
  path: string,
): KeyTypes {
  const keyTypes: Record<string, SqlType> = {};
  for (const [name, value] of Object.entries(record)) {
    keyTypes[name] = ParseFieldType(value, `${path}.${name}`).type;
  }
  return keyTypes;
}

export function ParseFieldType(field: FieldType, path: string): ParsedField {
  if (IsString(field)) {
    return { type: ParseToken(field, path) };
  }
  if (Array.isArray(field)) {
    if (field.length !== 1) {
      throw new Error(
        `Field '${path}' must declare exactly one element type, received ${field.length}`,
      );
    }
    return { type: ArrayOf(ParseFieldType(field[0], path).type) };
  }
  if (!IsObject(field)) {
    throw UnsupportedFieldType(String(field), path);
  }
  if (IsCodec(field)) {
    return { type: OPAQUE, codec: field };
  }
  return {
    type: JsonOf(ParseKeyTypes(field, path)),
  };
}

/**
 * Accepts a declared `_id`, which restates the key column rather than asking for a column.
 *
 * A schema that declares it is stating what the adapter already stores, so it is dropped from the
 * shape and the key column continues to serve it; {@link DocumentKeys} is what puts it back. Only
 * as the text the column is, though: any other declared type is a claim the adapter cannot honour.
 */
function AssertKeyRestated(declared: FieldType, path: string): void {
  const parsed = ParseFieldType(declared, `${path}.${ID_COLUMN}`);
  if (parsed.type.kind !== TEXT.kind || parsed.codec) {
    throw new Error(
      `Field '${ID_COLUMN}' on '${path}' restates the adapter's key column and must be declared 'string'`,
    );
  }
}

/**
 * Refuses a field whose column would be a reserved one. Where column names compare without case,
 * `_Instance` is refused as `_instance` is, and only `_id` itself restates the key.
 */
function AssertDeclarable(
  name: string,
  path: string,
  names: NamingSyntax,
): void {
  const folded = names.fold(name);
  if (RESERVED_COLUMNS.includes(folded)) {
    const reason = folded === name ? "" : "; column names compare without case";
    throw new Error(
      `Field '${name}' on '${path}' uses a reserved column name (${RESERVED_COLUMNS.join(", ")})${reason}`,
    );
  }
}

/** A table's declared fields in declaration order, parsed but not yet given columns; a declared `_id` is not one. */
type ParsedFields = ReadonlyMap<string, ParsedField>;

function ParseFields(table: TableDefinition, path: string): ParsedFields {
  const parsed = new Map<string, ParsedField>();
  for (const [name, declared] of Object.entries(table.fields ?? {})) {
    if (name === ID_COLUMN) {
      AssertKeyRestated(declared, path);
    } else {
      parsed.set(name, ParseFieldType(declared, `${path}.${name}`));
    }
  }
  return parsed;
}

/**
 * Gives each parsed field the column that stores it.
 *
 * Two fields that reach one column are refused: a long name is cut to fit the engine's identifier
 * limit, and column names may compare without case.
 */
function AssignColumns(
  parsed: ParsedFields,
  path: string,
  names: NamingSyntax,
): TableModel {
  const fields: Record<string, FieldSpec> = {};
  const owners = new Map<string, string>();
  for (const [name, { type, codec }] of parsed) {
    AssertDeclarable(name, path, names);
    const column = names.fit(name);
    const folded = names.fold(column);
    const owner = owners.get(folded);
    if (owner !== undefined) {
      throw new Error(
        `Fields '${owner}' and '${name}' on '${path}' both map to column '${column}'; rename one`,
      );
    }
    owners.set(folded, name);
    fields[name] = { column, type, codec };
  }
  return { fields };
}

/** Parses a table's fields into the columns that store them. */
export function ParseTable(
  table: TableDefinition,
  path: string,
  names: NamingSyntax,
): TableModel {
  return AssignColumns(ParseFields(table, path), path, names);
}

/**
 * Parses every table of a schema. `names` is asked for once every field has parsed, so a
 * declaration the parser rejects fails with its own message even where no engine has answered.
 */
export function ParseSchema(
  schemaId: string,
  schema: SchemaDefinition,
  names: () => NamingSyntax,
): SchemaModel {
  const parsed = Object.entries(schema).map(([tableId, table]) => {
    const path = `${schemaId}.${tableId}`;
    return { tableId, path, fields: ParseFields(table, path) };
  });
  const tables: SchemaModel = {};
  for (const { tableId, path, fields } of parsed) {
    tables[tableId] = AssignColumns(fields, path, names());
  }
  return tables;
}

/** The physical columns of the declared fields, in declaration order. */
export function DeclaredColumns(model: TableModel): string[] {
  return Object.values(model.fields).map((spec) => spec.column);
}
