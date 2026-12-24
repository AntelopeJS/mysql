import { type Sql, ident, int, join, sql } from "../../statement";
import type { KeyLookup } from "../sql-row-types";
import type { ScalarKind } from "../sql-types";
import { TEXT_END, TextSize } from "./text";

const COMMA = sql`, `;
const AND = sql` AND `;

/** The characters of a text the server groups and joins by. By a text of any length both take four times as long. */
const CUT = 400;
const BYTES_PER_CHAR = 2;

/** What two values share where they are equal: a text its first characters, and its hash where it has more. */
function PartsOf(value: Sql, kind: ScalarKind): readonly Sql[] {
  if (kind !== "text") {
    return [value];
  }
  const cut = sql`CAST(${value} + ${TEXT_END} AS nvarchar(${int(CUT)}))`;
  const isCut = sql`${TextSize(value)} > ${int((CUT - 1) * BYTES_PER_CHAR)}`;
  return [
    cut,
    sql`ISNULL(CASE WHEN ${isCut} THEN HASHBYTES('SHA2_256', ${value}) END, 0x)`,
  ];
}

/**
 * The bound keeps the server from looking the key up in the table once per row: it takes parsing the
 * JSON of a table for free, and so plans a scan of the table for each row it joins.
 */
export function FirstOfKey({ rows, sought, kind }: KeyLookup, alias: string) {
  const name = ident(alias);
  const parts = PartsOf(sql`v.[value]`, kind);
  const columns = parts.map((_, index) => ident(`k${index}`));
  const computed = parts.map(
    (part, index) => sql`${part} AS ${columns[index]}`,
  );
  const keyed = sql`SELECT v.[id], ${join(computed, COMMA)} FROM (${rows}) AS v`;
  const grouped = sql`SELECT TOP (${int(Number.MAX_SAFE_INTEGER)}) ${join(columns, COMMA)}, MIN([id]) AS [id] FROM (${keyed}) AS o WHERE ${columns[0]} IS NOT NULL GROUP BY ${join(columns, COMMA)}`;
  const matched = PartsOf(sought, kind).map(
    (part, index) => sql`${name}.${columns[index]} = ${part}`,
  );
  return {
    join: sql`LEFT JOIN (${grouped}) AS ${name} ON ${join(matched, AND)}`,
    value: sql`${name}.[id]`,
  };
}
