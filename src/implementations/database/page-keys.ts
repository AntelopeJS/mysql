import { type Sql, ident, join, param, sql } from "../../statement";
import { OUTPUT_COLUMN, type OrderTerm, type Relation } from "./relation";
import { FirstRows, FromItem, JoinOn, Render, RenderColumns } from "./render";
import { QualifiedColumn } from "./sql";
import { OPAQUE } from "./types";

const AND = sql` AND `;
const COMMA = sql`, `;

/** The rows that `keys` selects, joined to them by the row key, in the order of the relation. */
export function ReadByKeys(
  relation: Relation,
  rowKey: readonly Sql[],
  keys: Sql,
  alias: string,
): Relation {
  return {
    ...relation,
    joins: [
      JoinOn(
        "JOIN",
        FromItem(sql`(${keys})`, alias),
        KeyMatches(rowKey, alias),
      ),
    ],
    limit: undefined,
    offset: undefined,
  };
}

function KeyName(part: number): string {
  return `_key${part}`;
}

/** The columns of a row key, named as {@link ReadByKeys} reads them. */
export function KeysNamed(key: readonly Sql[]): Sql[] {
  return key.map((column, part) => sql`${column} AS ${ident(KeyName(part))}`);
}

/** Matches each column of a row key to the column {@link KeysNamed} named under `alias`. */
export function KeyMatches(key: readonly Sql[], alias: string): Sql {
  return join(
    key.map(
      (column, part) =>
        sql`${column} = ${QualifiedColumn(alias, KeyName(part))}`,
    ),
    AND,
  );
}

const APART = "_apart";

function TermName(part: number): string {
  return `_order${part}`;
}

/** The keys of a page whose rows that hold every sorted value are read apart from those that do not. */
export function KeysApart(
  relation: Relation,
  key: readonly Sql[],
  offset: number,
  count: number,
): Sql {
  const { orderBy } = relation;
  const sorted = orderBy.filter((term) => !term.breaksTie);
  const termsWithoutValue = sorted.length === 1 ? orderBy.slice(1) : orderBy;
  const isHeld = join(
    sorted.map((term) => sql`${term.sql} IS NOT NULL`),
    AND,
  );
  const selected = [
    ...KeysNamed(key),
    ...orderBy.map(
      (term, part) => sql`${term.sql} AS ${ident(TermName(part))}`,
    ),
  ];
  const firstWhere = (condition: Sql, terms: OrderTerm[]) =>
    RenderColumns(
      {
        ...relation,
        where: [...relation.where, condition],
        orderBy: terms,
        limit: offset + count,
        offset: undefined,
      },
      selected,
    );
  const rows = relation.dialect.sql.rows.concatenated(
    firstWhere(sql`(${isHeld})`, sorted),
    firstWhere(sql`(NOT (${isHeld}))`, termsWithoutValue),
  );
  const keys = key.map((_, part) => QualifiedColumn(APART, KeyName(part)));
  const terms = orderBy.map(({ descending }, part) => {
    const term = QualifiedColumn(APART, TermName(part));
    return descending ? sql`${term} DESC` : sql`${term} ASC`;
  });
  return FirstRows(
    relation.dialect,
    join(keys, COMMA),
    sql`FROM ${FromItem(rows, APART)} ORDER BY ${join(terms, COMMA)}`,
    { count, offset, ordered: true },
  );
}

const PROBE = "_probe";
const GROUP = "_group";
const ROW = "_row";
const HELD = "_held";
const AHEAD = "_ahead";
const PAGE = "_page";

/**
 * SQL NULL is read apart from the other values: PostgreSQL reads every row that holds none for a
 * condition that covers both. The last bound drops no key: it tells the planner how few there are.
 * The keys are computed once and kept: where the planner counts about one row in a full table, it
 * would otherwise choose the page again for each row it joins to it.
 */
export function KeysByValue(
  relation: Relation,
  key: readonly Sql[],
  offset: number,
  count: number,
): Sql {
  const [first, ...rest] = relation.orderBy;
  const { scalar } = relation.dialect.sql;
  const probe = Render({
    ...relation,
    orderBy: [first],
    projection: { sql: first.sql, type: OPAQUE },
    limit: offset + count,
    offset: undefined,
  });
  const probed = QualifiedColumn(PROBE, OUTPUT_COLUMN);
  const direction = first.descending ? sql`DESC` : sql`ASC`;
  const counted =
    offset > 0
      ? sql`, SUM(COUNT(*)) OVER (ORDER BY ${probed} ${direction} ROWS UNBOUNDED PRECEDING) - COUNT(*) AS ${ident(AHEAD)}`
      : sql``;
  const groups = sql`SELECT ${probed}, COUNT(*) AS ${ident(HELD)}${counted} FROM ${FromItem(sql`(${probe})`, PROBE)} GROUP BY ${probed} ORDER BY ${probed} ${direction}`;
  const value = QualifiedColumn(GROUP, OUTPUT_COLUMN);
  const held = QualifiedColumn(GROUP, HELD);
  const ahead = QualifiedColumn(GROUP, AHEAD);
  const skipped = scalar.greatest(sql`${param(offset)} - ${ahead}`, sql`0`);
  const rowsWhere = (...conditions: readonly Sql[]) => {
    const rows = RenderColumns(
      {
        ...relation,
        where: [...relation.where, ...conditions],
        orderBy: rest,
        limit: undefined,
        offset: undefined,
      },
      KeysNamed(key),
    );
    return offset > 0
      ? sql`(${rows} LIMIT ${held} - ${skipped} OFFSET ${skipped})`
      : sql`(${rows} LIMIT ${held})`;
  };
  const equal = rowsWhere(
    sql`${value} IS NOT NULL`,
    sql`(${first.sql} = ${value})`,
  );
  const absent = rowsWhere(sql`${value} IS NULL`, sql`(${first.sql} IS NULL)`);
  const keys = key.map((_, part) => QualifiedColumn(ROW, KeyName(part)));
  const isReached =
    offset > 0 ? sql` WHERE ${ahead} + ${held} > ${param(offset)}` : sql``;
  const page = sql`SELECT ${join(keys, COMMA)} FROM ${FromItem(sql`(${groups})`, GROUP)} CROSS JOIN LATERAL ${FromItem(sql`(${equal} UNION ALL ${absent})`, ROW)}${isReached} LIMIT ${param(count)}`;
  return sql`WITH ${ident(PAGE)} AS MATERIALIZED (${page}) SELECT * FROM ${ident(PAGE)}`;
}

const FEW_MATCHES = 300;
const MATCH = "_match";

/**
 * The keys of the rows a filter keeps are gathered up to a count. Where that is all of them, their
 * rows are sorted; past it, they are many enough to meet soon through the sort's own index. A read
 * of `m` of `n` rows through that index passes `n / m` of them for each row up to the page's end,
 * and a sort reads all `m`, so the count that parts the two grows with the root of the page's end.
 */
export function KeysByMatches(
  relation: Relation,
  key: readonly Sql[],
  readThrough: Sql,
  end: number,
): Sql {
  const few = Math.ceil(FEW_MATCHES * Math.sqrt(end));
  const matched = ident(MATCH);
  const held = sql`(SELECT COUNT(*) FROM ${matched})`;
  const matches = RenderColumns(
    { ...relation, orderBy: [], limit: few, offset: undefined },
    KeysNamed(key),
  );
  const sorted = RenderColumns(
    {
      ...relation,
      joins: [JoinOn("JOIN", matched, KeyMatches(key, MATCH))],
      where: [sql`(${held} < ${param(few)})`],
    },
    KeysNamed(key),
  );
  const met = RenderColumns(
    {
      ...relation,
      readThrough,
      where: [...relation.where, sql`(${held} >= ${param(few)})`],
    },
    KeysNamed(key),
  );
  return sql`WITH ${matched} AS (${matches}) (${sorted}) UNION ALL (${met})`;
}
