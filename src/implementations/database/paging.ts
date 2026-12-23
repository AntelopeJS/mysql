import type { QueryStage } from "@antelopejs/interface-database/common";

import type { SortedPageSyntax } from "../../dialect/sql-row-types";
import { Identity, type Sql, ident, join, param, sql } from "../../statement";
import type { DecodingContext } from "./context";
import { SlicesTableRows } from "./edge";
import { type IndexPlan, InstanceLookupColumns } from "./plan";
import { OUTPUT_COLUMN, type OrderTerm, type Relation } from "./relation";
import { FromItem, JoinOn, Render, RenderColumns, RowKeyOf } from "./render";
import { QualifiedColumn, ReadsColumn } from "./sql";
import { OPAQUE } from "./types";

const AND = sql` AND `;
const COMMA = sql`, `;

const BOUNDS: ReadonlySet<string> = new Set(["slice", "nth"]);

function PagesSortedRows(stages: readonly QueryStage[]): boolean {
  const sorted = stages.findIndex(({ stage }) => stage === "orderBy");
  return (
    sorted >= 0 && stages.slice(sorted).some(({ stage }) => BOUNDS.has(stage))
  );
}

/** A table's rows, with the key that settles their ties where the stages page through them sorted. */
export function KeyedForPages(
  relation: Relation,
  stages: readonly QueryStage[],
): Relation {
  const { origin, table } = relation;
  const isTable = table !== undefined || origin?.model.external !== undefined;
  return isTable && PagesSortedRows(stages)
    ? { ...relation, rowKey: RowKeyOf(relation) }
    : relation;
}

/**
 * The terms that settle the order of rows that tie on `sorted`: each column of the row key the sort
 * does not read already, in the sort's own direction. None where the relation is sorted already, or
 * where its rows have no key of their own.
 */
export function TieBreak(
  relation: Relation,
  sorted: readonly OrderTerm[],
): OrderTerm[] {
  const { rowKey = [], orderBy, distinct, aggregated } = relation;
  if (orderBy.length > 0 || distinct || aggregated) {
    return [];
  }
  const read = sorted.map((term) => Identity(term.sql));
  const descending = sorted.some((term) => term.descending);
  return rowKey
    .filter((column) => !read.some((term) => Identity(column).includes(term)))
    .map((column) => ({ sql: column, descending, breaksTie: true }));
}

function OnlySortedName(relation: Relation): string | undefined {
  const sorted = relation.orderBy.filter((term) => !term.breaksTie);
  const names = new Set(sorted.map((term) => term.sortedBy?.name));
  return names.size === 1 ? sorted[0].sortedBy?.name : undefined;
}

function ServingIndex(relation: Relation): IndexPlan | undefined {
  const { table, crossInstance } = relation;
  const name = OnlySortedName(relation);
  return crossInstance
    ? undefined
    : table?.plan.indexes.find(
        ({ id, parts }) =>
          id === name &&
          parts[0]?.kind === "instance" &&
          parts.every(({ kind }) => kind !== "elements"),
      );
}

function IsFoundOtherwise(relation: Relation, serving: IndexPlan): boolean {
  const { table, alias, where } = relation;
  if (!table) {
    return false;
  }
  const { plan } = table;
  const others = InstanceLookupColumns({
    ...plan,
    indexes: plan.indexes.filter((index) => index !== serving),
  });
  return where.some((condition) =>
    others.some((column) => ReadsColumn(condition, alias, column)),
  );
}

function ServingColumn(relation: Relation): string | undefined {
  const { lookupColumns = [] } = relation.origin?.model.external ?? {};
  const name = OnlySortedName(relation);
  const [sorted, ...rest] =
    (name && relation.source.field(name).native?.order) || [];
  return sorted && rest.length === 0
    ? lookupColumns.find(
        (column) =>
          Identity(sorted) ===
          Identity(QualifiedColumn(relation.alias, column)),
      )
    : undefined;
}

function ReadByKeys(
  relation: Relation,
  rowKey: readonly Sql[],
  keys: Sql,
  context: DecodingContext,
): Relation {
  const alias = context.nextAlias();
  const isCut = rowKey.map(
    (column, part) => sql`${column} = ${QualifiedColumn(alias, KeyName(part))}`,
  );
  return {
    ...relation,
    joins: [JoinOn("JOIN", FromItem(sql`(${keys})`, alias), join(isCut, AND))],
    limit: undefined,
    offset: undefined,
  };
}

function KeyName(part: number): string {
  return `_key${part}`;
}

function KeysNamed(key: readonly Sql[]): Sql[] {
  return key.map((column, part) => sql`${column} AS ${ident(KeyName(part))}`);
}

const APART = "_apart";

function TermName(part: number): string {
  return `_order${part}`;
}

function KeysApart(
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
  return sql`SELECT ${join(keys, COMMA)} FROM ${FromItem(rows, APART)} ORDER BY ${join(terms, COMMA)} LIMIT ${param(count)} OFFSET ${param(offset)}`;
}

const PROBE = "_probe";
const GROUP = "_group";
const ROW = "_row";
const HELD = "_held";
const AHEAD = "_ahead";

/**
 * SQL NULL is read apart from the other values: PostgreSQL reads every row that holds none for a
 * condition that covers both. The last bound drops no key: it tells the planner how few there are.
 */
function KeysByValue(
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
  const groups = sql`SELECT ${probed}, COUNT(*) AS ${ident(HELD)}, SUM(COUNT(*)) OVER (ORDER BY ${probed} ${direction} ROWS UNBOUNDED PRECEDING) - COUNT(*) AS ${ident(AHEAD)} FROM ${FromItem(sql`(${probe})`, PROBE)} GROUP BY ${probed}`;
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
    return sql`(${rows} LIMIT ${held} - ${skipped} OFFSET ${skipped})`;
  };
  const equal = rowsWhere(
    sql`${value} IS NOT NULL`,
    sql`(${first.sql} = ${value})`,
  );
  const absent = rowsWhere(sql`${value} IS NULL`, sql`(${first.sql} IS NULL)`);
  const keys = key.map((_, part) => QualifiedColumn(ROW, KeyName(part)));
  return sql`SELECT ${join(keys, COMMA)} FROM ${FromItem(sql`(${groups})`, GROUP)} CROSS JOIN LATERAL ${FromItem(sql`(${equal} UNION ALL ${absent})`, ROW)} WHERE ${ahead} + ${held} > ${param(offset)} LIMIT ${param(count)}`;
}

const MOST_ROWS_BY_KEY = 1_000;

function KeysOfPage(
  relation: Relation,
  key: readonly Sql[],
  index: IndexPlan | undefined,
  { kind }: SortedPageSyntax,
): Sql | undefined {
  const { limit, offset = 0, locked, origin } = relation;
  if (!limit || limit > MOST_ROWS_BY_KEY || locked) {
    return undefined;
  }
  const column = ServingColumn(relation);
  if (kind === "value") {
    return index || column
      ? KeysByValue(relation, key, offset, limit)
      : undefined;
  }
  const { uniqueColumns = [] } = origin?.model.external ?? {};
  return index?.unique || (column && uniqueColumns.includes(column))
    ? KeysApart(relation, key, offset, limit)
    : undefined;
}

/** A page of a sort that an index serves, still read through that index. Any other relation is returned as it is. */
export function SortedPage(
  relation: Relation,
  context: DecodingContext,
): Relation {
  const { rowKey, alias } = relation;
  const { sortedPage } = relation.dialect.sql.rows;
  if (!sortedPage || !rowKey || !SlicesTableRows(relation)) {
    return relation;
  }
  const index = ServingIndex(relation);
  if (sortedPage.kind === "apart" && sortedPage.through && index) {
    return IsFoundOtherwise(relation, index)
      ? relation
      : { ...relation, readThrough: sortedPage.through(alias, index.name) };
  }
  const keys = KeysOfPage(relation, rowKey, index, sortedPage);
  return keys ? ReadByKeys(relation, rowKey, keys, context) : relation;
}
