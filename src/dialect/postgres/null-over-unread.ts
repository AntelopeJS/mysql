import { type Sql, lit, sql } from "../../statement";

const MARKER = "antelopejs:null-over-unread:";

/** What the error quotes: the marker, the value the column holds, a tab, the column's name, the marker. */
const LOST = new RegExp(`${MARKER}([^\\t]*)\\t(.*)${MARKER}`, "s");

/**
 * `written`, but an error naming the column where it is NULL and `isUnread` says that what the column
 * holds is a value no read answers. The text that fails to be a boolean holds a value of the row, so
 * the planner cannot compute it before it knows that the condition is met.
 */
export function UnlessNullOver(
  column: string,
  held: Sql,
  isUnread: Sql,
  written: Sql,
): Sql {
  const named = lit(`\t${column}${MARKER}`);
  const failing = sql`(${lit(MARKER)} || (${held})::text || ${named})::boolean`;
  return sql`(CASE WHEN CASE WHEN ${written} IS NULL AND ${isUnread} THEN ${failing} END THEN ${held} ELSE ${written} END)`;
}

/** The column and the value that {@link UnlessNullOver} kept from a NULL, read off the error it raised. */
export function NullOverUnread(
  error: Error,
): { readonly column: string; readonly held: string } | undefined {
  const [, held, column] = LOST.exec(error.message) ?? [];
  return column === undefined ? undefined : { column, held };
}
