import { type Sql, ident, join, sql } from "../statement";
import type { InsertParts, KeyedRows, WriteSyntax } from "./write-types";

const COMMA = sql`, `;

function Names(columns: readonly string[]): Sql {
  return join(
    columns.map((column) => ident(column)),
    COMMA,
  );
}

/** An insert whose rows follow `VALUES`, however many, and that settles a taken key and answers by a clause each. */
export function PlainInsert(
  { table, alias, columns, rows, taken, answers }: InsertParts,
  defaults: Sql,
): Sql {
  const target = alias === undefined ? table : sql`${table} AS ${ident(alias)}`;
  const tuples = rows.map((values) => sql`(${join(values, COMMA)})`);
  const clauses = [
    columns.length === 0
      ? sql`INSERT INTO ${target} ${defaults}`
      : sql`INSERT INTO ${target} (${Names(columns)}) VALUES ${join(tuples, COMMA)}`,
  ];
  if (taken) {
    clauses.push(
      sql`ON CONFLICT (${Names(taken.key)}) DO UPDATE SET ${taken.set}`,
    );
  }
  if (answers) {
    clauses.push(
      sql`RETURNING ${answers.value(ident)} AS ${ident(answers.as)}`,
    );
  }
  return join(clauses, sql` `);
}

/** Writes by key on an engine that takes the table's alias where it names the table. */
export const PLAIN_KEYED_WRITES: Pick<
  WriteSyntax,
  "updateRows" | "removeRows"
> = {
  updateRows: ({ table, where }: KeyedRows, set) =>
    sql`UPDATE ${table} SET ${set} WHERE ${where}`,
  removeRows: ({ table, where }: KeyedRows) =>
    sql`DELETE FROM ${table} WHERE ${where}`,
};
