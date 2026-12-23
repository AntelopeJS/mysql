import {
  type Sql,
  Identity,
  ident,
  join,
  lit,
  param,
  sql,
} from "../../statement";
import { type Constant, ConstantOf, IsText, WiderOf } from "./constants";
import { TextSize } from "./text";

const COMMA = sql`, `;
const NULL_TEXT = Identity(sql`NULL`);

export function IsNull(value: Sql): boolean {
  return ConstantOf(value) === undefined && Identity(value) === NULL_TEXT;
}

/** A constant of the type every value of a column is read back as, or nothing where each is SQL NULL. */
function Widest(values: readonly Sql[]): Constant | undefined {
  return values
    .flatMap((value) => ConstantOf(value) ?? [])
    .reduce<Constant | undefined>(
      (widest, one) => (widest ? WiderOf(widest, one) : one),
      undefined,
    );
}

/** The type a column of constants is read back as; any column takes a text that is SQL NULL. */
function TypeOf(values: readonly Sql[]): Sql {
  return Widest(values)?.type ?? sql`nvarchar(1)`;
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

/**
 * Whether `columns` equal one of several rows of constants, or nothing where a value is computed.
 * The server looks each row up in an index that the columns lead. Written as `IN` or `OR`, a list
 * costs a plan per length, and past some 60 rows of two columns the server reads the whole index.
 */
export function AmongConstants(
  columns: readonly Sql[],
  rows: readonly (readonly Sql[])[],
): Sql | undefined {
  const source = ConstantRows(
    columns.map((_, index) => `k${index}`),
    rows,
  );
  if (!source) {
    return undefined;
  }
  const matched = columns.map((column, index) => {
    const held = sql`k.${ident(`k${index}`)}`;
    const widest = Widest(rows.map((row) => row[index]));
    const same = sql`${column} = ${held}`;
    return widest && IsText(widest)
      ? sql`${same} AND ${TextSize(column)} = ${TextSize(held)}`
      : same;
  });
  return sql`EXISTS (SELECT 1 FROM ${source} AS k WHERE ${join(matched, sql` AND `)})`;
}
