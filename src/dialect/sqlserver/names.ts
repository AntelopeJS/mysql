import { FittedNamesOf } from "../fitted-names";
import { type NamingSyntax, type TableName, TableReference } from "../names";
import { MAX_INSTANCE_ID_CHARS } from "../../implementations/database/utils";
import { Bind, type Sql, lit, param, sql } from "../../statement";
import { MAX_NAME_CHARS, SPELLING } from "./spelling";

/** The most bytes the clustered key of a table spans, which is the primary key of every owned one. */
const PRIMARY_KEY_BYTES = 900;

const BYTES_PER_CHAR = 2;

/** What the primary key leaves to `_id`, after `_instance`. */
const MAX_ID_CHARS = PRIMARY_KEY_BYTES / BYTES_PER_CHAR - MAX_INSTANCE_ID_CHARS;

/** The property that signs what the module made: a key column with its definition, an index with its signature. */
export const SIGNATURE_PROPERTY = "antelopejs";

const { names, keyColumn } = FittedNamesOf(MAX_NAME_CHARS);

export const KeyColumnName = keyColumn;

/** The names are bound as one argument, so that the server plans the same text once for any number of them. */
function Alike(names: readonly string[]): Sql {
  const listed = sql`OPENJSON(${param(JSON.stringify(names))})`;
  return sql`SELECT TOP (1) a.value AS first, b.value AS second FROM ${listed} AS a JOIN ${listed} AS b ON CAST(a.[key] AS int) < CAST(b.[key] AS int) AND a.value = b.value COLLATE CATALOG_DEFAULT`;
}

/** SQL Server's names. An index is named within its table, and no name is reserved. */
export const NAMES: NamingSyntax = {
  ...names,
  alike: Alike,
  limits: { id: MAX_ID_CHARS, instance: MAX_INSTANCE_ID_CHARS },
  ignoresEndSpaces: true,
};

/** A table's name as the server's functions take it: quoted, inside a text. */
export function NameText(table: TableName): Sql {
  return lit(Bind(TableReference(table), SPELLING).sql);
}

/** Runs `create` where nothing sits at the name of the object it creates. */
export function CreateMissing(object: TableName, create: Sql): Sql {
  return sql`IF OBJECT_ID(${NameText(object)}) IS NULL ${create}`;
}
