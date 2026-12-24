import { type Sql, sql } from "../statement";
import type { Walk } from "./sql-types";

/** The subqueries over a walk's rows, which `from` names with their alias, on an engine whose aggregates take any operand. */
export function PlainWalkReads(from: Sql): Pick<Walk, "aggregate" | "select"> {
  const select = (selected: Sql, where?: Sql) =>
    sql`(SELECT ${selected} FROM ${from}${where ? sql` WHERE ${where}` : sql``})`;
  return {
    aggregate: (operand, reduce, where) => select(reduce(operand), where),
    select,
  };
}
