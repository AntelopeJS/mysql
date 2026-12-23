import type { BoundClauses, RowBounds, RowSyntax } from "../sql-row-types";
import { HeldRow } from "./held-row";
import { AmongConstants } from "./rows-source";
import { type Sql, ident, join, param, sql } from "../../statement";

const HELD = ident("value");

/** An argument arrives as a `float`, and a row count is a whole number. */
function Count(count: number): Sql {
  return sql`CAST(${param(count)} AS bigint)`;
}

/** A sort that settles nothing, where the server asks for one. A dedup takes only what it selects. */
function AnyOrder(distinct: boolean): Sql {
  return distinct ? sql`ORDER BY 1` : sql`ORDER BY (SELECT NULL)`;
}

/** `TOP` bounds a select whether it sorts or not, and to no row too, which `FETCH` refuses. `OFFSET` belongs to an `ORDER BY`, which a derived table takes only with one of the two. */
function Limit({ count, offset, ordered, distinct }: RowBounds): BoundClauses {
  if (offset === undefined || count === 0) {
    if (count !== undefined) {
      return { head: sql`TOP (${Count(count)})` };
    }
    return ordered ? { tail: sql`OFFSET 0 ROWS` } : {};
  }
  const skipped = sql`OFFSET ${Count(offset)} ROWS`;
  const taken =
    count === undefined
      ? skipped
      : sql`${skipped} FETCH NEXT ${Count(count)} ROWS ONLY`;
  return { tail: ordered ? taken : sql`${AnyOrder(distinct)} ${taken}` };
}

function Hold(value: Sql, alias: string) {
  return {
    from: HeldRow({ value }),
    value: sql`${ident(alias)}.${HELD}`,
  };
}

function Applied(select: Sql, alias: string, column: string) {
  return {
    join: sql`OUTER APPLY (${select}) AS ${ident(alias)}`,
    value: sql`${ident(alias)}.${ident(column)}`,
  };
}

/**
 * A column of another owner compares by its collation, which a list read out of an argument does not
 * take, and by its type, which each value is converted to.
 */
function OneOf(
  columns: readonly Sql[],
  rows: readonly (readonly Sql[])[],
  isNative: boolean,
): Sql | undefined {
  if (!isNative) {
    return rows.length === 1 ? undefined : AmongConstants(columns, rows);
  }
  return columns.length === 1
    ? sql`${columns[0]} IN (${join(
        rows.map(([value]) => value),
        sql`, `,
      )})`
    : undefined;
}

/** SQL Server picks between loop, hash and merge joins, and reads the outer row in a derived table. */
export const ROWS: RowSyntax = {
  nullSafeEqual: (left, right) =>
    sql`EXISTS (SELECT ${left} INTERSECT SELECT ${right})`,
  alwaysReading: (value) => sql`(${value} IS NULL OR 1 = 1)`,
  concatenated: (left, right) =>
    sql`(SELECT * FROM (${left}) AS l UNION ALL SELECT * FROM (${right}) AS r)`,
  limit: Limit,
  anyOrder: sql`(SELECT NULL)`,
  lock: { hint: sql`WITH (UPDLOCK, ROWLOCK)` },
  oneOf: OneOf,
  lookup: Applied,
  lift: (value, alias) =>
    Applied(sql`SELECT ${value} AS ${HELD}`, alias, "value"),
  among: {
    test: (value, rows) => sql`(${value} IN ${rows})`,
    needsIndex: false,
    ordersById: false,
  },
  joinScope: (column, value) => sql`(${column} = ${value})`,
  nestedLoopJoin: false,
  hold: Hold,
  holdBare: Hold,
  nullFields: "absent",
  aggregatesGroupTerms: false,
  countsDistinct: true,
  termOfGroup: (term) => term,
  aggregateOf: (call, operand, kept) =>
    call(sql`CASE WHEN ${kept} THEN ${operand} END`),
};
