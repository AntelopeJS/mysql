import type { RowSyntax } from "../sql-row-types";
import { type Sql, ident, join, param, sql } from "../../statement";
import { JSON_SYNTAX } from "./sql-json";
import { SCALAR } from "./sql-scalar";

const HELD = "value";

function Limit(
  count: number | undefined,
  offset: number | undefined,
): Sql | undefined {
  const bounds = [
    ...(count === undefined ? [] : [sql`LIMIT ${param(count)}`]),
    ...(offset === undefined ? [] : [sql`OFFSET ${param(offset)}`]),
  ];
  return bounds.length === 0 ? undefined : join(bounds, sql` `);
}

function Hold(value: Sql, alias: string) {
  return {
    from: sql`(SELECT ${value} AS ${ident(HELD)})`,
    value: sql`${ident(alias)}.${ident(HELD)}`,
  };
}

export const ROWS: RowSyntax = {
  nullSafeEqual: (left, right) => sql`(${left} IS NOT DISTINCT FROM ${right})`,
  nullSafeKey: (value) => sql`ARRAY[${value}]`,
  alwaysReading: (value) => sql`(${value} IS NULL OR true)`,
  concatenated: (left, right) => sql`((${left}) UNION ALL (${right}))`,
  dropsUnreadValue: true,
  limit: ({ count, offset }) => ({ tail: Limit(count, offset) }),
  lock: { clause: sql`FOR UPDATE` },
  lookup: (subselect, alias, column) => ({
    join: sql`LEFT JOIN LATERAL (${subselect}) AS ${ident(alias)} ON true`,
    value: sql`${ident(alias)}.${ident(column)}`,
  }),
  aheadOfLookup: {
    documented: (column, kind, { left }) => {
      const value = kind === "float" ? SCALAR.documentFloat(column) : column;
      return left === undefined
        ? value
        : sql`(CASE WHEN ${left} IS NULL THEN ${value} ELSE ${JSON_SYNTAX.as(left, kind)} END)`;
    },
    keysOnce: true,
    pagesApart: true,
  },
  among: {
    test: (value, rows) => sql`(${value} = ANY (ARRAY${rows}))`,
    texts: (array) => sql`(SELECT jsonb_array_elements_text(${array}))`,
    needsIndex: false,
    converts: true,
    ordersById: false,
  },
  sortedPage: { kind: "value" },
  mergesPageLast: "values",
  tieKey: (id) => sql`${id} COLLATE "C"`,
  joinScope: (column, value) => sql`(${column} = ${value})`,
  nestedLoopJoin: false,
  hold: Hold,
  holdBare: Hold,
  nullFields: "null",
  fence: { clause: sql`OFFSET 0`, streams: true },
  aggregatesGroupTerms: false,
  countsDistinct: false,
  termOfGroup: (term) => sql`(array_agg(${term}))[1]`,
  anyRow: (condition) => sql`bool_or(${condition})`,
  aggregateOf: (call, operand, kept) =>
    sql`${call(operand)} FILTER (WHERE ${kept})`,
};
