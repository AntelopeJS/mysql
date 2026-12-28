import type { DocumentMade, RowSyntax } from "../sql-row-types";
import type { ScalarKind } from "../sql-types";
import { type Sql, ident, param, sql } from "../../statement";
import { JSON_SYNTAX, SortKey } from "./sql-json";
import { SCALAR } from "./sql-scalar";
import { AsWrittenInstant } from "./sql-time";

const HELD = "value";

/** SQLite takes no `OFFSET` without a `LIMIT`, and reads a negative one as none. */
function Limit(
  count: number | undefined,
  offset: number | undefined,
): Sql | undefined {
  if (count === undefined && offset === undefined) {
    return undefined;
  }
  const limit =
    count === undefined ? sql`LIMIT -1` : sql`LIMIT ${param(count)}`;
  return offset === undefined ? limit : sql`${limit} OFFSET ${param(offset)}`;
}

function Hold(value: Sql, alias: string) {
  return {
    from: sql`(SELECT ${value} AS ${ident(HELD)})`,
    value: sql`${ident(alias)}.${ident(HELD)}`,
  };
}

/**
 * An aggregate of an outer query, where the query around it reads it inside an aggregate of its own:
 * SQLite takes one there only below a subselect.
 */
function InSubselect(aggregate: Sql): Sql {
  return sql`(SELECT ${aggregate})`;
}

/** The clause that keeps a subquery from being flattened into the query that reads it, which a `LIMIT` alone does not. */
const UNFLATTENED = sql`LIMIT -1 OFFSET 0`;

/**
 * The document of a row holds the overflow column's members after the declared ones. SQLite reads the
 * first member of a name, and a merge, which JavaScript makes, keeps the last one and no infinity.
 */
function Documented(
  column: Sql,
  kind: ScalarKind,
  { left, merged }: DocumentMade,
): Sql {
  const own = kind === "timestamp" ? AsWrittenInstant(column) : column;
  const held =
    left && merged === "row"
      ? sql`(CASE WHEN ${left} IS NULL THEN ${own} ELSE ${JSON_SYNTAX.as(left, kind)} END)`
      : own;
  return kind === "float" && merged ? SCALAR.documentFloat(held) : held;
}

/**
 * SQLite joins by nested loops alone. It looks a derived table's rows up through an index it builds
 * for the statement, where the condition names a column of that table. It never moves the left side
 * of a `CROSS JOIN` inside: with no statistics it takes a page of rows for a large table, and would
 * read the whole joined table to look the page's rows up.
 */
export const ROWS: RowSyntax = {
  nullSafeEqual: (left, right) => sql`(${left} IS ${right})`,
  alwaysReading: (value) => sql`(${value} IS NULL OR 1)`,
  concatenated: (left, right) =>
    sql`(SELECT * FROM (${left}) UNION ALL SELECT * FROM (${right}))`,
  dropsUnreadValue: true,
  limit: ({ count, offset }) => ({ tail: Limit(count, offset) }),
  lock: {},
  lookup: (subselect) => ({ value: sql`(${subselect})` }),
  aheadOfLookup: { documented: Documented },
  mergesPageLast: "values",
  among: {
    test: (value, rows) => sql`(${value} IN ${rows})`,
    needsIndex: false,
    converts: false,
    ordersById: false,
  },
  tieKey: (id) => id,
  joinScope: (column, value) => sql`(${column} = ${value})`,
  nestedLoopJoin: true,
  lookupJoin: "CROSS JOIN",
  keyedJoin: {
    unmerged: (select) => sql`${select} ${UNFLATTENED}`,
    jsonHash: SortKey,
    unindexed: (column) => column,
  },
  hold: Hold,
  holdBare: Hold,
  nullFields: "absent",
  fence: { clause: UNFLATTENED, streams: true },
  aggregatesGroupTerms: false,
  countsDistinct: true,
  termOfGroup: (term) => InSubselect(sql`min(${term})`),
  mapperAggregate: InSubselect,
  anyRow: (condition) => sql`max(${condition})`,
  aggregateOf: (call, operand, kept) =>
    sql`${call(operand)} FILTER (WHERE ${kept})`,
};
