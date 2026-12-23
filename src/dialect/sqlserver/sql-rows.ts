import type { BoundClauses, RowBounds, RowSyntax } from "../sql-row-types";
import type { Ordering } from "../../implementations/database/json";
import { FirstOfKey } from "./first-of-key";
import { HeldRow } from "./held-row";
import { AmongConstants } from "./rows-source";
import type { SqlType } from "../../implementations/database/types";
import { IsOneTerm, type Sql, ident, join, param, sql } from "../../statement";

const HELD = ident("value");
const AND = sql` AND `;

/** Twenty of 100,000 rows are found in 0.3 to 0.85 of the time their documents sort in, and 20,000 in 1.05. */
const PAGE_OF_IDS = 1000;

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

function HeldValue(value: Sql): Sql {
  const { from, value: held } = Hold(value, "h");
  return sql`(SELECT ${held} FROM ${from} AS h)`;
}

/** No aggregate that holds a value takes a `bit`. */
function ComputedOnce(value: Sql, { kind }: SqlType): Sql {
  if (IsOneTerm(value)) {
    return value;
  }
  return kind === "bool"
    ? sql`CAST(${HeldValue(sql`CAST(${value} AS tinyint)`)} AS bit)`
    : HeldValue(value);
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

/** One row of a key against another: equal in every part, or past it in the first part they differ in. */
function ComparedRows(
  left: readonly Sql[],
  right: readonly Sql[],
  operator: Ordering,
): Sql {
  const same = left.map((part, index) => sql`${part} = ${right[index]}`);
  if (operator === "=") {
    return sql`(${join(same, AND)})`;
  }
  const last = left.length - 1;
  const strict = operator.startsWith("<") ? sql`<` : sql`>`;
  const orEqual = operator.startsWith("<") ? sql`<=` : sql`>=`;
  const past = left.map((part, index) => {
    const compares =
      index === last && operator.endsWith("=") ? orEqual : strict;
    const test = sql`${part} ${compares} ${right[index]}`;
    return sql`(${join([...same.slice(0, index), test], AND)})`;
  });
  return sql`(${join(past, sql` OR `)})`;
}

/** SQL Server picks between loop, hash and merge joins, and reads the outer row in a derived table. */
export const ROWS: RowSyntax = {
  compared: ComparedRows,
  nullSafeEqual: (left, right) =>
    sql`EXISTS (SELECT ${left} INTERSECT SELECT ${right})`,
  alwaysReading: (value) => sql`(${value} IS NULL OR 1 = 1)`,
  concatenated: (left, right) =>
    sql`(SELECT * FROM (${left}) AS l UNION ALL SELECT * FROM (${right}) AS r)`,
  limit: Limit,
  pageOfIds: PAGE_OF_IDS,
  sortsOnce: true,
  anyOrder: sql`(SELECT NULL)`,
  lock: { hint: sql`WITH (UPDLOCK, ROWLOCK)` },
  oneOf: OneOf,
  lookup: Applied,
  firstOfKey: FirstOfKey,
  lift: (value, alias) =>
    Applied(sql`SELECT ${value} AS ${HELD}`, alias, "value"),
  among: {
    test: (value, rows) => sql`(${value} IN ${rows})`,
    needsIndex: false,
    converts: false,
    ordersById: false,
  },
  joinScope: (column, value) => sql`(${column} = ${value})`,
  nestedLoopJoin: false,
  hold: Hold,
  holdBare: Hold,
  computedOnce: ComputedOnce,
  nullFields: "absent",
  aggregatesGroupTerms: false,
  countsDistinct: true,
  termOfGroup: (term) => term,
  aggregateOf: (call, operand, kept) =>
    call(sql`CASE WHEN ${kept} THEN ${operand} END`),
};
