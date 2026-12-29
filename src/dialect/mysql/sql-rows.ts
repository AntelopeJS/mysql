import type { RowSyntax, SortedPageSyntax } from "../sql-row-types";
import type { SqlType } from "../../implementations/database/types";
import { type Sql, ident, param, sql } from "../../statement";
import { type Flavour, type Held, HeldRead } from "./flavour";

/** `OFFSET` needs a `LIMIT`, and the largest one the server takes stands for none. */
const NO_LIMIT = sql`18446744073709551615`;

/**
 * An equality on an index's leading column makes MySQL read a joined table by `ref` access, which
 * it never hash joins, so a join no index can look up reads every row of the value once per row of
 * the other side. A closed range names the same rows, since every table compares in a binary
 * collation that pads nothing, and is read once by a range scan and hash joined.
 */
function Limit(
  count: number | undefined,
  offset: number | undefined,
): Sql | undefined {
  if (count === undefined && offset === undefined) {
    return undefined;
  }
  const limit = count === undefined ? NO_LIMIT : param(count);
  return offset === undefined
    ? sql`LIMIT ${limit}`
    : sql`LIMIT ${limit} OFFSET ${param(offset)}`;
}

function JoinScope(column: Sql, value: Sql, lookup: boolean): Sql {
  return lookup
    ? sql`(${column} = ${value})`
    : sql`(${column} >= ${value} AND ${column} <= ${value})`;
}

/**
 * A lookup is joined laterally where the engine can, which reads it once per row like a scalar
 * subquery but lets the plan see it; MariaDB has no lateral join and reads it inline.
 */
function Lookup(flavour: Flavour): RowSyntax["lookup"] {
  if (!flavour.lateral) {
    return (subselect) => ({ value: sql`(${subselect})` });
  }
  return (subselect, alias, column) => ({
    join: sql`LEFT JOIN LATERAL (${subselect}) AS ${ident(alias)} ON TRUE`,
    value: sql`${ident(alias)}.${ident(column)}`,
  });
}

/**
 * MariaDB merges a derived table that holds no row bound, and 11.8 ignores the `NO_MERGE` hint, so
 * a bound that keeps every row keeps it unmerged.
 */
const EVERY_ROW = sql`LIMIT ${NO_LIMIT}`;

/** MySQL drops the order of a derived table with no row bound, and `STRAIGHT_JOIN` reads that table first. */
function InKeyOrder(keys: Sql, alias: string, table: Sql): Sql {
  return sql`(${keys} ${EVERY_ROW}) AS ${ident(alias)} STRAIGHT_JOIN ${table}`;
}

/**
 * A number stays one, so that a negative zero equals 0. Any other value is its text's CRC-32, since
 * MariaDB keys no `LONGTEXT`, which a declared string is.
 */
function NullSafeKey(value: Sql, { kind }: SqlType): Sql {
  return kind === "float"
    ? sql`COALESCE(${value}, 0)`
    : sql`CRC32(COALESCE(${value}, ''))`;
}

/** MariaDB keys a derived table on an equality that reads its column bare, and on nothing else. */
function Unindexed(column: Sql): Sql {
  return sql`(${column} + 0)`;
}

/**
 * MySQL drops the primary key from the end of an index whose key would then pass its longest one, as
 * an index on a text does, and sorts every row for a term on `_id`. MariaDB keeps it. An optimizer
 * hint only warns of a missing index, and the rows then tie in any order; `FORCE INDEX` is refused.
 */
const THROUGH_INDEX: SortedPageSyntax = {
  kind: "apart",
  through: (index) => sql`FORCE INDEX (${ident(index)})`,
};

export function RowsOf(flavour: Flavour): RowSyntax {
  const rows: RowSyntax = {
    nullSafeEqual: (left, right) => sql`(${left} <=> ${right})`,
    alwaysReading: (value) => sql`(${value} <=> ${value})`,
    concatenated: (left, right) => sql`((${left}) UNION ALL (${right}))`,
    limit: ({ count, offset }) => ({ tail: Limit(count, offset) }),
    lock: { clause: sql`FOR UPDATE` },
    lookup: Lookup(flavour),
    aheadOfLookup: {
      documented: (column) => column,
      ...(flavour.lateral && { keysOnce: true, pagesApart: true }),
    },
    among: {
      test: (value, rows) => sql`(${value} IN ${rows})`,
      needsIndex: true,
      converts: true,
      ordersById: true,
      ...(flavour.lateral && { inKeyOrder: InKeyOrder }),
    },
    sortedPage: flavour.lateral ? THROUGH_INDEX : { kind: "apart" },
    mergesPageLast: "values",
    tieKey: (id) => id,
    joinScope: JoinScope,
    nestedLoopJoin: flavour.nestedLoopJoin !== undefined,
    nullFields: "absent",
    fence: { clause: EVERY_ROW, streams: false },
    aggregatesGroupTerms: flavour.aggregatesGroupTerms,
    countsDistinct: true,
    termOfGroup: (term) => sql`MIN(${term})`,
    anyRow: (condition) => sql`(MAX(${condition}) = 1)`,
    aggregateOf: (call, operand, kept) =>
      call(sql`CASE WHEN ${kept} THEN ${operand} END`),
    hold: (value, alias) => {
      const held: Held = { name: "value", value, kind: "json" };
      return {
        from: flavour.hold([held]),
        value: HeldRead(flavour, alias, held),
      };
    },
    holdBare: (value, alias) => {
      const held: Held = { name: "value", value, kind: "json" };
      return {
        from: flavour.holdBare(held),
        value: HeldRead(flavour, alias, held),
      };
    },
  };
  const nestedLoop = flavour.nestedLoopJoin;
  return nestedLoop
    ? {
        ...rows,
        mergesPageLast: "queries",
        nullSafeKey: NullSafeKey,
        fence: { clause: EVERY_ROW, streams: false, holdsSubselects: true },
        keyedJoin: {
          unmerged: (select) => sql`${select} ${EVERY_ROW}`,
          unindexed: Unindexed,
          jsonHash: nestedLoop.jsonHash,
        },
      }
    : rows;
}
