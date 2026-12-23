import { IsOneTerm, type Sql, ident, join, sql } from "../../statement";

const COMMA = sql`, `;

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
  if (sources.every(IsOneTerm)) {
    return row;
  }
  const held = names.map(
    (name) => sql`MAX(o.${ident(name)}) AS ${ident(name)}`,
  );
  return sql`(SELECT ${join(held, COMMA)} FROM ${row} AS o)`;
}
