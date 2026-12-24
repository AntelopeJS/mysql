import type { SqlType } from "../../implementations/database/types";
import { IsOneTerm, type Sql, ident, join, sql } from "../../statement";

const COMMA = sql`, `;

/** Casts of a column or a constant, which cost nothing to read again either. */
const casts = new WeakSet<Sql>();

function IsReadAgain(value: Sql): boolean {
  return IsOneTerm(value) || casts.has(value);
}

/** A value as a `float`, which is held no more than the value is. */
export function AsFloat(value: Sql): Sql {
  const cast = sql`CAST(${value} AS float)`;
  if (IsReadAgain(value)) {
    casts.add(cast);
  }
  return cast;
}

/**
 * A one-row table of the values a statement computes, each once however often it is read. The
 * optimizer puts what a plain derived table selects in the place of every read of it, so a value
 * that reads another twice, and is itself read twice, would compute the first four times. It does
 * not look through an aggregate. `sources` are what the values are computed from, where that is not
 * the values themselves: one that is a column or a constant costs nothing to read again.
 */
export function HeldRow(
  values: Readonly<Record<string, Sql>>,
  sources: readonly Sql[] = Object.values(values),
): Sql {
  const names = Object.keys(values);
  const row = sql`(SELECT ${join(
    names.map((name) => sql`${values[name]} AS ${ident(name)}`),
    COMMA,
  )})`;
  if (sources.every(IsReadAgain)) {
    return row;
  }
  const held = names.map(
    (name) => sql`MAX(o.${ident(name)}) AS ${ident(name)}`,
  );
  return sql`(SELECT ${join(held, COMMA)} FROM ${row} AS o)`;
}

/** What a statement makes of a value held in a row of its own. No aggregate that holds one takes a `bit`. */
export function WithHeld(
  value: Sql,
  { kind }: SqlType,
  compute: (value: Sql) => Sql,
): Sql {
  const held = sql`h.[value]`;
  return kind === "bool"
    ? sql`(SELECT ${compute(sql`CAST(${held} AS bit)`)} FROM ${HeldRow({ value: sql`CAST(${value} AS tinyint)` })} AS h)`
    : sql`(SELECT ${compute(held)} FROM ${HeldRow({ value })} AS h)`;
}
