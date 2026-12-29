import { type Sql, ident, sql } from "../statement";
import type { DeclaredColumn } from "../implementations/database/plan";
import { IsJsonBacked } from "../implementations/database/types";
import { EXTRA_COLUMN } from "../implementations/database/utils";
import { type TableName, TableReference } from "./names";
import type { JsonSyntax } from "./sql-types";

/**
 * Which values of a declared field a move takes out of `_extra`, each over what the column holds.
 *
 * - `all`: every one. One the column cannot hold, a null included, empties the column and stays in
 *   `_extra`.
 * - `held`: those the column can hold. A row with any other keeps what its column holds.
 */
export type MovedValues = "all" | "held";

/** How an engine reads a declared field out of `_extra`. */
export interface OverflowRead {
  readonly json: Pick<JsonSyntax, "hasKey" | "removeKeys">;
  /** The value of the field as its column holds it, SQL NULL where the column cannot. */
  readonly value: (column: DeclaredColumn) => Sql;
}

const EXTRA = ident(EXTRA_COLUMN);

/** The overflow read for an engine whose JSON syntax implements `member`, `present` and `as`. */
export function OverflowReadOf(
  json: Pick<JsonSyntax, "hasKey" | "removeKeys" | "member" | "present" | "as">,
): OverflowRead {
  return {
    json,
    value: ({ field, type }) => {
      const member = json.member(EXTRA, field);
      return IsJsonBacked(type)
        ? json.present(member)
        : json.as(member, type.kind);
    },
  };
}

/** Moves a declared field out of `_extra` and into its column, on the rows `within` keeps. */
export function MoveValues(
  { json, value }: OverflowRead,
  table: TableName,
  column: DeclaredColumn,
  moved: MovedValues,
  within: Sql = sql``,
): Sql {
  const target = ident(column.name);
  const read = value(column);
  const rest = json.removeKeys(EXTRA, [column.field]);
  if (moved === "held") {
    return sql`UPDATE ${TableReference(table)} SET ${target} = ${read}, ${EXTRA} = ${rest} WHERE ${read} IS NOT NULL${within}`;
  }
  return sql`UPDATE ${TableReference(table)} SET ${target} = ${read}, ${EXTRA} = CASE WHEN ${read} IS NULL THEN ${EXTRA} ELSE ${rest} END WHERE ${json.hasKey(EXTRA, column.field)} AND (${target} IS NOT NULL OR ${read} IS NOT NULL)${within}`;
}

/**
 * Whether some row holds in `_extra`, under a value of the column, one the column cannot hold: one
 * row, `hidden` 1 or 0.
 */
export function HidesValue(
  { json, value }: OverflowRead,
  table: TableName,
  column: DeclaredColumn,
): Sql {
  const hidden = sql`SELECT 1 FROM ${TableReference(table)} WHERE ${ident(column.name)} IS NOT NULL AND ${json.hasKey(EXTRA, column.field)} AND ${value(column)} IS NULL`;
  return sql`SELECT CASE WHEN EXISTS (${hidden}) THEN 1 ELSE 0 END AS hidden`;
}
