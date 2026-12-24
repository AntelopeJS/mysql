import type { QueryStage } from "@antelopejs/interface-database/common";

import type { SortedPageSyntax } from "../../dialect/sql-row-types";
import {
  HoldsSubselect,
  Identity,
  type Sql,
  ident,
  join,
  param,
  ReadsTable,
  Replaced,
  sql,
} from "../../statement";
import type { DecodingContext } from "./context";
import { SlicesTableRows } from "./edge";
import { KeyColumnsOf, TextCapacity } from "./paths";
import { type IndexPlan, InstanceLookupColumns } from "./plan";
import { OUTPUT_COLUMN, type OrderTerm, type Relation } from "./relation";
import {
  FirstRows,
  FromItem,
  HasFlag,
  IsLookupColumn,
  JoinOn,
  type RelationFlag,
  Render,
  RenderColumns,
  RowKeyOf,
} from "./render";
import { RowsReadBy } from "./row-window";
import { MergedMember, MergedRowSource, type RowSource } from "./row-source";
import {
  type Compiled,
  QualifiedColumn,
  ReadsColumn,
  ReadsRelation,
} from "./sql";
import { HasFixedSize, OPAQUE } from "./types";
import { InPlaceFor } from "./wrap";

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

/** What ends the rows a sort can still be read from, once a projection reshaped them. */
const SORT_BLOCKERS: readonly RelationFlag[] = [
  "limit",
  "offset",
  "distinct",
  "aggregated",
];

/**
 * The member `name` that a `merge` lays over each row, as the merged document answers it, for a page
 * that is sorted by it ahead of the merge. Nothing where the engine merges cheaply, where the query
 * reads every sorted row, or inside another query. Nothing either for a nested query over rows that
 * are {@link Fenced}, which computes it once per row where a sort computes it once per term.
 */
export function MemberSortedAhead(
  relation: Relation,
  name: string,
  context: DecodingContext,
  later: readonly QueryStage[],
): Compiled | undefined {
  const { dialect, projection } = relation;
  const member = projection?.laid?.members.get(name);
  if (
    !member ||
    projection?.laid?.readByQuery ||
    !dialect.sql.rows.mergesPageLast ||
    context.depth > 0 ||
    HasFlag(relation, SORT_BLOCKERS) ||
    (relation.overUnmerged && HoldsSubselect(member.sql)) ||
    RowsReadBy(later)?.limit === undefined
  ) {
    return undefined;
  }
  return MergedMember(dialect, member);
}

/**
 * What `build` makes of the rows a `merge` yields, read ahead of that merge, where the page that
 * follows is sorted by a member {@link MemberSortedAhead} can read: the sort would merge every row to
 * read what a mapper made of a merged one. Nothing where another stage comes between the two, nor
 * over rows that are {@link Fenced}: a default holds its value in a subselect, which there the sort
 * reads from the merged row. Nothing either where a nested query of `build` reads a merged field,
 * since the sort would spell that query many times over, and the server holds each.
 */
export function MergedAhead<T>(
  relation: Relation,
  context: DecodingContext,
  later: readonly QueryStage[],
  build: (rows: RowSource) => T,
): T | undefined {
  const { dialect, projection } = relation;
  const laid = projection?.laid;
  const [sort, ...paged] = later;
  if (
    !laid ||
    laid.readByQuery ||
    !dialect.sql.rows.mergesPageLast ||
    context.depth > 0 ||
    sort?.stage !== "orderBy" ||
    HasFlag(relation, SORT_BLOCKERS) ||
    relation.overUnmerged ||
    RowsReadBy(paged)?.limit === undefined
  ) {
    return undefined;
  }
  const over = laid.over.sql;
  const rows = new MergedRowSource(dialect, projection, laid, () =>
    context.readMerged(over),
  );
  return context.attempt(() => {
    const built = build(rows);
    return context.readsMergedInside(over) ? undefined : built;
  });
}

const SORTED = "_sorted";

/**
 * The rows joined to a derived table of their keys, each beside what a nested query answers for it,
 * and the value the rows are sorted by read from there, where a later merge made that value of the
 * answer, as a default does: the sort spells the value once per term and per kind it may be of, and
 * the engine runs each query it finds. A value that reads the row too is held whole, in a second such
 * table, since the engine merges every row to sort by columns of both sides of the join. Nothing for
 * an answer or a value of any size, which the server would hold for every row.
 */
export function SortedBeside(
  relation: Relation,
  name: string,
  value: Compiled,
  context: DecodingContext,
): { readonly relation: Relation; readonly value: Compiled } | undefined {
  const { dialect, rowKey, joins, orderBy, projection } = relation;
  const { keyedJoin } = dialect.sql.rows;
  const { members, values = [] } = projection?.laid ?? {};
  const answers = values.filter(
    (laid) =>
      laid !== members?.get(name) &&
      HasFixedSize(laid.type) &&
      ReadsTable(laid.sql),
  );
  if (!keyedJoin || !rowKey || joins.length > 0 || orderBy.length > 0) {
    return undefined;
  }
  const alias = context.nextAlias();
  const answer = QualifiedColumn(alias, SORTED);
  const [read] = answers
    .map(({ sql: queried }) => ({
      queried,
      sorted: Replaced(value.sql, queried, answer),
    }))
    .filter(({ sorted }) => sorted !== value.sql && !ReadsTable(sorted));
  const readsRow = read && ReadsRelation(read.sorted, relation.alias);
  if (!read || (readsRow && !HasFixedSize(value.type))) {
    return undefined;
  }
  const joinedTo = (rows: Relation, held: Sql, as: string) => {
    const columns = [...KeysNamed(rowKey), sql`${held} AS ${ident(SORTED)}`];
    const keys = keyedJoin.unmerged(RenderColumns(rows, columns));
    return ReadByKeys({ ...relation, where: [] }, rowKey, keys, as);
  };
  const beside = joinedTo(relation, read.queried, alias);
  if (!readsRow) {
    return { relation: beside, value: { sql: read.sorted, type: value.type } };
  }
  const outer = context.nextAlias();
  return {
    relation: joinedTo(beside, read.sorted, outer),
    value: { sql: QualifiedColumn(outer, SORTED), type: value.type },
  };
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

function IsFilteredBy(
  relation: Relation,
  indexes: readonly IndexPlan[],
): boolean {
  const { table, alias, where } = relation;
  if (!table) {
    return false;
  }
  const columns = InstanceLookupColumns({ ...table.plan, indexes });
  return where.some((condition) =>
    columns.some((column) => ReadsColumn(condition, alias, column)),
  );
}

function IsFoundOtherwise(relation: Relation, serving: IndexPlan): boolean {
  const { indexes = [] } = relation.table?.plan ?? {};
  return IsFilteredBy(
    relation,
    indexes.filter((index) => index !== serving),
  );
}

/**
 * Whether a filtered page of the sort is worth cutting by its matches. MySQL reads an index with no
 * text in the order of `_id` too, and picks between it and the filter's index itself. Where a filter
 * fixes the sorted value, it reads the index forward even for a descending sort, so the pages read
 * through the index would not go on from the ones that are sorted.
 */
function IsCutByMatches(relation: Relation, serving: IndexPlan): boolean {
  const keysText = serving.parts
    .flatMap(KeyColumnsOf)
    .some((key) => TextCapacity(key) !== undefined);
  const isDescending = relation.orderBy.some((term) => term.descending);
  return keysText && !(isDescending && IsFilteredBy(relation, [serving]));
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

/** Whether one index serves the sort of a page and another its filter, so that how many rows the filter keeps tells which to read. */
function PicksAnIndex(
  relation: Relation,
  serving: IndexPlan | undefined,
): boolean {
  if (serving) {
    return IsFoundOtherwise(relation, serving);
  }
  const { lookupColumns = [] } = relation.origin?.model.external ?? {};
  const sorted = ServingColumn(relation);
  return (
    sorted !== undefined &&
    lookupColumns.some(
      (column) =>
        column !== sorted &&
        relation.where.some((condition) =>
          ReadsColumn(condition, relation.alias, column),
        ),
    )
  );
}

function ReadByKeys(
  relation: Relation,
  rowKey: readonly Sql[],
  keys: Sql,
  alias: string,
): Relation {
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

const FEW_MATCHES = 300;
const MATCH = "_match";

/**
 * The keys of the rows a filter keeps are gathered up to a count. Where that is all of them, their
 * rows are sorted; past it, they are many enough to meet soon through the sort's own index. A read
 * of `m` of `n` rows through that index passes `n / m` of them for each row up to the page's end,
 * and a sort reads all `m`, so the count that parts the two grows with the root of the page's end.
 */
function KeysByMatches(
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
  const isMatch = key.map(
    (column, part) => sql`${column} = ${QualifiedColumn(MATCH, KeyName(part))}`,
  );
  const sorted = RenderColumns(
    {
      ...relation,
      joins: [JoinOn("JOIN", matched, join(isMatch, AND))],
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

const MOST_ROWS_BY_KEY = 1_000;

/** Whether the page holds the first rows of an index, by the `column` that serves the sort or by its first term. */
function StartsAnIndex(
  relation: Relation,
  sorted: Sql,
  column: string | undefined,
): boolean {
  const { offset = 0 } = relation;
  return (
    offset === 0 && (column !== undefined || IsLookupColumn(relation, sorted))
  );
}

/**
 * Whether the page may merge every row it sorts: MariaDB can sort through a temporary table of the
 * merged rows where a term of the sort holds a query.
 */
function MergesToSort({ dialect, projection, orderBy }: Relation): boolean {
  return (
    dialect.sql.rows.mergesPageLast === true &&
    projection?.laid !== undefined &&
    orderBy.some((term) => HoldsSubselect(term.sql))
  );
}

function KeysOfPage(
  relation: Relation,
  key: readonly Sql[],
  index: IndexPlan | undefined,
  syntax: SortedPageSyntax,
  readThrough: Sql | undefined,
): Sql | undefined {
  const { limit, offset = 0, locked, origin, orderBy } = relation;
  const [first] = orderBy;
  if (!first || !limit || limit > MOST_ROWS_BY_KEY || locked) {
    return undefined;
  }
  if (readThrough) {
    return KeysByMatches(relation, key, readThrough, offset + limit);
  }
  const column = ServingColumn(relation);
  if (syntax.kind === "value") {
    return index || column
      ? KeysByValue(relation, key, offset, limit)
      : undefined;
  }
  const { uniqueColumns = [] } = origin?.model.external ?? {};
  if (index?.unique || (column && uniqueColumns.includes(column))) {
    return KeysApart(relation, key, offset, limit);
  }
  const choosesKeys = syntax.choosesKeys ?? MergesToSort(relation);
  return choosesKeys && !StartsAnIndex(relation, first.sql, column)
    ? RenderColumns(relation, KeysNamed(key))
    : undefined;
}

/**
 * Whether the engine could not choose the page's keys in a derived table, since one of its conditions
 * may read the row of a query outside it.
 */
function ReadsOuterRowApart(
  relation: Relation,
  context: DecodingContext,
): boolean {
  return (
    InPlaceFor(context, context.readsOuterRow) !== undefined &&
    !relation.where.every((condition) => context.readsNoOuterRow(condition))
  );
}

/**
 * A page of a sort that an index serves, still read through that index, and on an engine that chooses
 * the keys of a page first, any page but one an index starts with. Any other relation is returned as
 * it is, and so is a page the engine could not read apart for the outer row it reads.
 */
export function SortedPage(
  relation: Relation,
  context: DecodingContext,
): Relation {
  const { rowKey } = relation;
  const { sortedPage } = relation.dialect.sql.rows;
  if (
    !sortedPage ||
    !rowKey ||
    !SlicesTableRows(relation) ||
    ReadsOuterRowApart(relation, context)
  ) {
    return relation;
  }
  const index = ServingIndex(relation);
  const { through, plannedAlone } =
    sortedPage.kind === "apart" ? sortedPage : {};
  if (plannedAlone && PicksAnIndex(relation, index)) {
    context.ending = plannedAlone;
  }
  const readThrough = index && through?.(index.name);
  if (readThrough && index && !IsFoundOtherwise(relation, index)) {
    return { ...relation, readThrough };
  }
  if (readThrough && index && !IsCutByMatches(relation, index)) {
    return relation;
  }
  const keys = KeysOfPage(relation, rowKey, index, sortedPage, readThrough);
  return keys
    ? ReadByKeys(relation, rowKey, keys, context.nextAlias())
    : relation;
}
