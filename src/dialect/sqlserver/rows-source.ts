import {
  type Sql,
  Identity,
  ident,
  join,
  lit,
  param,
  sql,
} from "../../statement";
import { ConstantOf } from "./constants";

const COMMA = sql`, `;
const NULL_TEXT = Identity(sql`NULL`);

export function IsNull(value: Sql): boolean {
  return ConstantOf(value) === undefined && Identity(value) === NULL_TEXT;
}

/** The type a column of constants is read back as; any column takes a text that is SQL NULL. */
function TypeOf(values: readonly Sql[]): Sql {
  const typed = values.map(ConstantOf).find((one) => one !== undefined);
  return typed?.type ?? sql`nvarchar(max)`;
}

/**
 * Rows of constants as a table to put after `FROM`, each column under its name, or nothing where a
 * value is computed. They are bound as one argument, so any number of them is one statement and one
 * plan: a statement takes 2,100 arguments, and a list of rows 1,000 rows.
 */
export function ConstantRows(
  columns: readonly string[],
  rows: readonly (readonly Sql[])[],
): Sql | undefined {
  const carried = rows.map((row) =>
    row.map((value) =>
      IsNull(value) ? null : (ConstantOf(value)?.carried ?? undefined),
    ),
  );
  if (carried.some((row) => row.includes(undefined))) {
    return undefined;
  }
  const read = columns.map(
    (name, index) =>
      sql`${ident(name)} ${TypeOf(rows.map((row) => row[index]))} ${lit(`$[${index}]`)}`,
  );
  return sql`OPENJSON(${param(JSON.stringify(carried))}) WITH (${join(read, COMMA)})`;
}
