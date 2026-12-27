import type {
  ConflictSyntax,
  RowMatch,
  TargetedRows,
  WriteSyntax,
} from "../write-types";
import { PLAIN_KEYED_WRITES, PlainInsert } from "../plain-writes";
import { type Sql, ident, join, sql } from "../../statement";

const AND = sql` AND `;
const COMMA = sql`, `;

function Tuple(items: readonly Sql[]): Sql {
  return items.length === 1 ? items[0] : sql`(${join(items, COMMA)})`;
}

function Side(on: readonly RowMatch[], side: "written" | "selected"): Sql[] {
  return on.map((match) => match[side]);
}

function Targeted({ on, read, readAlias }: TargetedRows): Sql {
  const selected = join(Side(on, "selected"), COMMA);
  return sql`${Tuple(Side(on, "written"))} IN (SELECT ${selected} FROM (${read}) AS ${ident(readAlias)})`;
}

const CONFLICT: ConflictSyntax = {
  incoming: (column) => sql`excluded.${ident(column)}`,
  merged: (stored, incoming) => sql`ajs_merge(${stored}, ${incoming})`,
  together: (statements) => statements,
  answered: (inserts) => inserts,
  checksProposed: true,
};

/**
 * One connection writes at a time, and a statement that changes rows holds the write lock from its
 * start, so no write computes from a row another one is changing.
 */
export const WRITES: WriteSyntax = {
  locksRead: false,
  checksWritten: false,
  transacts: false,
  before: "written",
  assignment: (_alias, column, value) => sql`${ident(column)} = ${value}`,
  assignments: (rows, columns, document, values) => {
    const names = columns.map((column) => ident(column));
    const alias = ident(document.alias);
    const column = ident(document.column);
    const read = join(values(sql`${alias}.${column}`), COMMA);
    return {
      rows,
      set: sql`${Tuple(names)} = (SELECT ${read} FROM (SELECT ${document.value} AS ${column} LIMIT 1) AS ${alias})`,
    };
  },
  update: (rows, { set, where }) =>
    sql`UPDATE ${rows.table} SET ${set} WHERE ${join([Targeted(rows), ...where], AND)}`,
  remove: (rows) => sql`DELETE FROM ${rows.table} WHERE ${Targeted(rows)}`,
  insert: (parts) => PlainInsert(parts, sql`DEFAULT VALUES`),
  answersInserts: true,
  ...PLAIN_KEYED_WRITES,
  conflict: CONFLICT,
};
