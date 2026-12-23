import assert from "node:assert";

import {
  Bind,
  HoldsSubselect,
  Identity,
  IsQualifiedName,
  type Sql,
  ident,
  join,
  sql,
  throughIndex,
} from "../../statement";
import type { BoundClauses, RowBounds } from "../../dialect/sql-row-types";
import type { Dialect } from "../../dialect";
import type { DecodingContext } from "./context";
import { EXTRA_COLUMN, ID_COLUMN, INSTANCE_COLUMN } from "./utils";
import { type Compiled, QualifiedColumn } from "./sql";
import { DeclaredColumns, PhysicalOrder, type TableModel } from "./fields";
import { InstanceLookupColumns } from "./plan";
import { ExternalNames } from "./external-row-source";
import type { RowsRead } from "./row-window";
import {
  OUTPUT_COLUMN,
  type OrderTerm,
  type Relation,
  RequireOrigin,
  TableRelation,
  ValueRelation,
} from "./relation";

const COMMA = sql`, `;
const AND = sql` AND `;

/** An external relation's select list: each member read as its value, under its own name. */
function ExternalColumns(relation: Relation, model: TableModel): Sql[] {
  return ExternalNames(model).map(
    (name) => sql`${relation.source.field(name).sql} AS ${ident(name)}`,
  );
}

function RowNames(relation: Relation): string[] {
  const origin = RequireOrigin(relation);
  if (origin.model.external) {
    return ExternalNames(origin.model);
  }
  return PhysicalOrder(
    ID_COLUMN,
    INSTANCE_COLUMN,
    DeclaredColumns(origin.model),
    EXTRA_COLUMN,
  );
}

function RowColumns(relation: Relation): Sql[] {
  const model = RequireOrigin(relation).model;
  if (model.external) {
    return ExternalColumns(relation, model);
  }
  return RowNames(relation).map((column) =>
    QualifiedColumn(relation.alias, column),
  );
}

function SelectList(relation: Relation): Sql {
  const projection = relation.projection;
  if (!projection) {
    return join(RowColumns(relation), COMMA);
  }
  return sql`${projection.sql} AS ${ident(OUTPUT_COLUMN)}`;
}

type ClauseBuilder = (relation: Relation) => Sql | undefined;

function BoundsOf(relation: Relation): BoundClauses {
  return relation.dialect.sql.rows.limit({
    count: relation.limit,
    offset: relation.offset,
    ordered: relation.orderBy.length > 0,
    distinct: relation.distinct,
  });
}

function Select(relation: Relation, selected: Sql): Sql {
  const modifier = relation.distinct ? sql`DISTINCT ` : sql``;
  const { head } = BoundsOf(relation);
  return head
    ? sql`SELECT ${modifier}${head} ${selected}`
    : sql`SELECT ${modifier}${selected}`;
}

/** A select of the rows of one table that `where` keeps, each locked against every other writer. */
export function LockedRows(
  { sql: { rows } }: Dialect,
  selected: Sql,
  table: Sql,
  where: Sql,
): Sql {
  const { hint, clause } = rows.lock;
  const from = hint ? sql`${table} ${hint}` : table;
  const read = sql`SELECT ${selected} FROM ${from} WHERE ${where}`;
  return clause ? sql`${read} ${clause}` : read;
}

/** The first `count` rows of a select written as its list and its clauses from `FROM` on. */
export function FirstRows(
  dialect: Dialect,
  selected: Sql,
  clauses: Sql,
  bounds: Pick<RowBounds, "count" | "ordered">,
): Sql {
  const { head, tail } = dialect.sql.rows.limit({ ...bounds, distinct: false });
  const list = head ? sql`${head} ${selected}` : selected;
  return tail
    ? sql`SELECT ${list} ${clauses} ${tail}`
    : sql`SELECT ${list} ${clauses}`;
}

function SelectClause(relation: Relation): Sql {
  return Select(relation, SelectList(relation));
}

/** A relation's FROM text at its alias, as a FROM or join clause names it. */
export function FromItem(from: Sql, alias: string): Sql {
  return sql`${from} AS ${ident(alias)}`;
}

function FromClause(relation: Relation): Sql {
  const { from, alias, readThrough, locked, dialect } = relation;
  const item = FromItem(from, alias);
  const { hint } = dialect.sql.rows.lock;
  const index = readThrough ? throughIndex(sql` ${readThrough}`, sql``) : sql``;
  const lock = locked && hint ? sql` ${hint}` : sql``;
  return sql`FROM ${item}${index}${lock}`;
}

const JOIN_KEYWORDS = {
  JOIN: sql`JOIN`,
  "LEFT JOIN": sql`LEFT JOIN`,
  "CROSS JOIN": sql`CROSS JOIN`,
};

/** The joins every engine spells alike; a lookup's lateral is the dialect's to spell. */
export type JoinKind = keyof typeof JOIN_KEYWORDS;

/** A join of an already-rendered FROM item, on a condition. */
export function JoinOn(kind: JoinKind, item: Sql, on: Sql): Sql {
  return sql`${JOIN_KEYWORDS[kind]} ${item} ON ${on}`;
}

/**
 * The identity of each row of a table read as itself, `_instance` and `_id`, beside each of
 * `columns` computed once per row under its name, selected under the relation's own clauses.
 */
export function KeyedIdentities(
  relation: Relation,
  columns: Readonly<Record<string, Sql>>,
): Sql {
  const computed = Object.entries(columns).map(
    ([name, value]) => sql`${value} AS ${ident(name)}`,
  );
  return sql`SELECT ${join([...IdentityColumns(relation), ...computed], COMMA)} ${RenderClauses(relation, BODY)}`;
}

/** Each row's `_instance` and `_id`, as the relation's alias reads them. */
export function IdentityColumns(relation: Relation): Sql[] {
  return [INSTANCE_COLUMN, ID_COLUMN].map((name) =>
    QualifiedColumn(relation.alias, name),
  );
}

/**
 * The columns that tell each row of a row-mode relation from every other: `_id` and then `_instance`,
 * or the key columns of an external relation, which may have none.
 */
export function RowKeyOf(relation: Relation): readonly Sql[] | undefined {
  const { external } = RequireOrigin(relation).model;
  if (!external) {
    const [instance, id] = IdentityColumns(relation);
    return [id, instance];
  }
  if (!external.key) {
    return undefined;
  }
  const id = relation.source.field(ID_COLUMN);
  return id.native?.order ?? [id.sql];
}

function JoinClauses(relation: Relation): Sql | undefined {
  if (relation.joins.length === 0) {
    return undefined;
  }
  return join(relation.joins, sql` `);
}

function WhereClause(relation: Relation): Sql | undefined {
  if (relation.where.length === 0) {
    return undefined;
  }
  return sql`WHERE ${join(relation.where, AND)}`;
}

function GroupByClause(relation: Relation): Sql | undefined {
  if (relation.groupBy.length === 0) {
    return undefined;
  }
  return sql`GROUP BY ${join(
    relation.groupBy.map((term) => term.sql),
    COMMA,
  )}`;
}

function Terms(orderBy: readonly OrderTerm[]): Sql {
  const terms = orderBy.map((term) =>
    term.descending ? sql`${term.sql} DESC` : sql`${term.sql} ASC`,
  );
  return join(terms, COMMA);
}

/** The relation's sort terms, each once where the engine takes none twice. */
function SortedOnce({ orderBy, dialect }: Relation): readonly OrderTerm[] {
  if (!dialect.sql.rows.sortsOnce) {
    return orderBy;
  }
  const seen = new Set<string>();
  return orderBy.filter(({ sql: term }) => {
    const text = Identity(term);
    const isFirst = !seen.has(text);
    seen.add(text);
    return isFirst;
  });
}

/** The relation's sort terms as an `ORDER BY` lists them, or nothing for an unordered relation. */
export function OrderTerms(relation: Relation): Sql | undefined {
  if (relation.orderBy.length === 0) {
    return undefined;
  }
  const sorted = SortedOnce(relation);
  const all = Terms(sorted);
  return relation.readThrough
    ? throughIndex(Terms(sorted.filter((term) => !term.breaksTie)), all)
    : all;
}

function OrderByClause(relation: Relation): Sql | undefined {
  const terms = OrderTerms(relation);
  return terms === undefined ? undefined : sql`ORDER BY ${terms}`;
}

/**
 * Takes the order terms off the relation, for a stream aggregate that absorbs it: no ordering can
 * change what the aggregate reduces to. The refusal asserts that a term carries no bound value: a
 * discarded term holding one would leave nothing wrong in the text, but an order term that ever
 * decodes an argument has to be rendered into a subselect instead, and this says so where that
 * edit lands.
 */
export function AbsorbOrder(relation: Relation): void {
  const terms = OrderTerms(relation);
  assert(
    terms === undefined ||
      Bind(terms, relation.dialect.spelling).args.length === 0,
    "An order term must carry no bound value, since absorbing an aggregate discards it",
  );
  relation.orderBy = [];
}

function HavingClause(relation: Relation): Sql | undefined {
  const having = relation.having ?? [];
  return having.length === 0 ? undefined : sql`HAVING ${join(having, AND)}`;
}

function LimitClause(relation: Relation): Sql | undefined {
  const { tail } = BoundsOf(relation);
  return (
    tail ??
    (relation.fenced ? relation.dialect.sql.rows.fence?.clause : undefined)
  );
}

/** The clauses that choose the rows, between the select list and their order. */
const BODY: ClauseBuilder[] = [
  FromClause,
  JoinClauses,
  WhereClause,
  GroupByClause,
  HavingClause,
];

function LockClause(relation: Relation): Sql | undefined {
  return relation.locked ? relation.dialect.sql.rows.lock.clause : undefined;
}

/** Every clause after the select list. */
const TAIL: ClauseBuilder[] = [...BODY, OrderByClause, LimitClause, LockClause];

const CLAUSES: ClauseBuilder[] = [SelectClause, ...TAIL];

function RenderClauses(relation: Relation, builders: ClauseBuilder[]): Sql {
  const clauses = builders
    .map((build) => build(relation))
    .filter((clause) => clause !== undefined);
  return join(clauses, sql` `);
}

/** Whether an index looks a row up by a column, within its instance. */
export function IsLookupColumn(
  { alias, table }: Relation,
  column: Sql,
): boolean {
  const text = Identity(column);
  return (
    table !== undefined &&
    InstanceLookupColumns(table.plan).some(
      (name) => Identity(QualifiedColumn(alias, name)) === text,
    )
  );
}

/** What a page of ids is held as, beside the table whose rows it chose. */
const PAGE = "page";

/**
 * The relation with its page chosen by a select of ids alone, where the engine asks for it and no
 * index answers the rows in their order. The rows are then read by those ids and sorted among
 * themselves, so what the statement selects is computed for them only.
 */
function PagedByIds(relation: Relation): Relation {
  const { dialect, table, limit, orderBy, joins, locked } = relation;
  const { pageOfIds } = dialect.sql.rows;
  if (
    pageOfIds === undefined ||
    limit === undefined ||
    limit > pageOfIds ||
    orderBy.length === 0 ||
    joins.length > 0 ||
    locked ||
    !table ||
    table.model.external ||
    IsLookupColumn(relation, orderBy[0].sql) ||
    HasFlag(relation, ["distinct", "aggregated"])
  ) {
    return relation;
  }
  const ids = sql`(${RenderColumns(relation, IdentityColumns(relation))})`;
  const chosen = [INSTANCE_COLUMN, ID_COLUMN].map(
    (name) =>
      sql`${QualifiedColumn(relation.alias, name)} = ${QualifiedColumn(PAGE, name)}`,
  );
  return {
    ...relation,
    joins: [JoinOn("JOIN", FromItem(ids, PAGE), join(chosen, AND))],
    where: [],
    limit: undefined,
    offset: undefined,
  };
}

export function Render(relation: Relation): Sql {
  return RenderClauses(PagedByIds(relation), CLAUSES);
}

/** The relation's rows, each answered as `columns` rather than as the relation's own output. */
export function RenderColumns(
  relation: Relation,
  columns: readonly Sql[],
): Sql {
  return sql`${Select(relation, join(columns, COMMA))} ${RenderClauses(relation, TAIL)}`;
}

/** Whether something already bounds the rows a relation answers. */
export function IsBounded({ limit, offset }: Relation): boolean {
  return limit !== undefined || offset !== undefined;
}

/**
 * The relation as a derived table selects it, where one of the values it `selected` is computed,
 * since a statement the table is merged into computes a value once per place that reads it.
 *
 * It answers no row past the last its reader reads, and that bound keeps it unmerged. Without one it
 * is fenced. An engine that stores a fenced table computes every row before the first is read, so
 * there only a subselect is worth it, and only where the query answers every row. Over a table that
 * is unmerged already MariaDB finds no outer column in a subselect it merges, so there it always is.
 */
export function Fenced(
  relation: Relation,
  selected: readonly Compiled[],
  read?: RowsRead,
): Relation {
  const computed = selected.filter((value) => !IsQualifiedName(value.sql));
  if (IsBounded(relation) || computed.length === 0) {
    return relation;
  }
  if (read?.limit !== undefined) {
    const last = Math.min(read.offset + read.limit, Number.MAX_SAFE_INTEGER);
    return { ...relation, limit: last };
  }
  const { fence } = relation.dialect.sql.rows;
  const isWorthIt =
    fence?.streams ||
    ((read?.answered || relation.overUnmerged) &&
      computed.some((value) => HoldsSubselect(value.sql)));
  return fence && isWorthIt ? { ...relation, fenced: true } : relation;
}

/**
 * The relation as a derived table selects it, on an engine that computes the value it yields again
 * at each place that reads the column. A grouped row's value stays, since its aggregates belong to
 * the select that groups.
 */
export function ComputedOnce(relation: Relation): Relation {
  const { computedOnce } = relation.dialect.sql.rows;
  const { projection, aggregated } = relation;
  if (!computedOnce || !projection || aggregated) {
    return relation;
  }
  const { sql: value, type } = projection;
  return {
    ...relation,
    projection: { sql: computedOnce(value, type), type },
  };
}

/**
 * Renders the relation into a subselect and starts a fresh one over it, addressing its output at a
 * new alias.
 *
 * `Prepare` is the door to a *conditional* wrap; `Nested` is the door for a relation becoming a
 * FROM item of another relation, where the wrap is unconditional. Row mode survives, because the
 * rendered select list keeps the physical column names, but the key columns do not: the select
 * list holds the stored columns only. `single` and `absent` carry through; `aggregated` does not.
 */
export function Nested(relation: Relation, context: DecodingContext): Relation {
  return NestedBeside(relation, [], "", context).relation;
}

function KeyBeside(relation: Relation): readonly Sql[] {
  const { projection, distinct, aggregated, table, rowKey } = relation;
  if (!projection || !rowKey || distinct || aggregated) {
    return [];
  }
  const [id, ...rest] = rowKey;
  return table ? [relation.dialect.sql.rows.tieKey(id), ...rest] : rowKey;
}

/** A fresh relation over a subselect of `relation`, addressing its output as {@link Nested} does. */
function Wrapped(
  relation: Relation,
  from: Sql,
  context: DecodingContext,
): Relation {
  const alias = context.nextAlias();
  const projection = relation.projection;
  const wrapped = projection
    ? ValueRelation(relation.dialect, from, alias, projection.type)
    : TableRelation(
        relation.dialect,
        from,
        alias,
        RequireOrigin(relation),
        "output",
      );
  wrapped.single = relation.single;
  wrapped.absent = relation.absent;
  wrapped.overUnmerged = IsUnmerged(relation) || undefined;
  wrapped.rowKey =
    relation.rowKey && !projection ? RowKeyOf(wrapped) : undefined;
  return wrapped;
}

const ROW_NUMBER_COLUMN = "_row";

/** A name for one more column, free of every name the select list gives; MySQL folds their case. */
function FreeColumn(relation: Relation, base = ROW_NUMBER_COLUMN): string {
  const selected = relation.projection ? [OUTPUT_COLUMN] : RowNames(relation);
  const taken = new Set(selected.map((name) => name.toLowerCase()));
  let name = base;
  while (taken.has(name)) {
    name = `_${name}`;
  }
  return name;
}

/**
 * Wraps the relation as {@link Nested} does, and keeps its order: each sort term is selected beside
 * the row, and the fresh relation sorts by those columns. A derived table's own `ORDER BY` orders
 * nothing outside it, and MariaDB reads its rows in another order. The subselect keeps its own
 * `ORDER BY`, row bounds and lock, so a bounded relation keeps the rows its order chose.
 */
export function NestedInOrder(
  relation: Relation,
  context: DecodingContext,
): Relation {
  if (relation.orderBy.length === 0) {
    return Nested(relation, context);
  }
  const { relation: wrapped, columns } = NestedBeside(
    relation,
    relation.orderBy.map((term) => term.sql),
    "_order",
    context,
  );
  wrapped.orderBy = relation.orderBy.map((term, index) => ({
    sql: columns[index],
    descending: term.descending,
  }));
  return wrapped;
}

/** A relation over another one's rows, and the columns it selects beside each row. */
export interface RowsBeside {
  relation: Relation;
  columns: Sql[];
}

/**
 * Wraps the relation as {@link Nested} does, with each of `terms` selected beside the row under a
 * free name starting with `base`, and answers the columns of the fresh relation that hold them. The
 * row key a value would lose is selected beside it as well.
 */
export function NestedBeside(
  relation: Relation,
  terms: readonly Sql[],
  base: string,
  context: DecodingContext,
): RowsBeside {
  const beside = [
    ...terms.map((term, index) => ({ term, name: `${base}${index}` })),
    ...KeyBeside(relation).map((term, index) => ({
      term,
      name: `_key${index}`,
    })),
  ].map(({ term, name }) => ({ term, name: FreeColumn(relation, name) }));
  const selected = beside.map(
    ({ term, name }) => sql`${term} AS ${ident(name)}`,
  );
  const select = join(
    [SelectClause(ComputedOnce(relation)), ...selected],
    COMMA,
  );
  const rest = RenderClauses(relation, TAIL);
  const wrapped = Wrapped(relation, sql`(${select} ${rest})`, context);
  const columns = beside.map(({ name }) =>
    QualifiedColumn(wrapped.alias, name),
  );
  if (columns.length > terms.length) {
    wrapped.rowKey = columns.slice(terms.length);
  }
  return { relation: wrapped, columns: columns.slice(0, terms.length) };
}

/** A relation whose rows are numbered in the order they had, and the column holding the number. */
export interface NumberedRows {
  relation: Relation;
  rowNumber: Sql;
}

/**
 * Numbers the relation's rows in its own order and starts a fresh relation over them, ordered by
 * that number, so a row bound the statement computes can be a comparison with it: the engine takes
 * only a constant or a bound value as a `LIMIT`. The window runs after every clause of the select
 * it is in, so the caller has wrapped a row bound, an aggregate and a dedup first. A block a write
 * locks keeps its lock in the numbering select, which reads the table.
 */
export function Numbered(
  relation: Relation,
  context: DecodingContext,
): NumberedRows {
  const column = FreeColumn(relation);
  const terms = OrderTerms(relation) ?? relation.dialect.sql.rows.anyOrder;
  const order = terms === undefined ? sql`` : sql`ORDER BY ${terms}`;
  const select = sql`${SelectClause(ComputedOnce(relation))}, ROW_NUMBER() OVER (${order}) AS ${ident(column)}`;
  const body = RenderClauses(relation, [...BODY, LockClause]);
  const numbered = Wrapped(relation, sql`(${select} ${body})`, context);
  const rowNumber = QualifiedColumn(numbered.alias, column);
  numbered.orderBy = [{ sql: rowNumber, descending: false }];
  return { relation: numbered, rowNumber };
}

export type RelationFlag =
  | "projection"
  | "limit"
  | "offset"
  | "distinct"
  | "ordered"
  | "aggregated";

/**
 * The flags that block absorbing a predicate into `WHERE`, which is the relation's own clause order.
 * A `WHERE` runs before the clauses that choose rows and cannot mention an aggregate, and a pending
 * projection blocks it as it blocks every stage that resolves a field.
 */
export const WHERE_BLOCKERS: readonly RelationFlag[] = [
  "projection",
  "limit",
  "offset",
  "distinct",
  "aggregated",
];

type RelationPredicate = (relation: Relation) => boolean;

const FLAG_PREDICATES: Record<RelationFlag, RelationPredicate> = {
  projection: (relation) => relation.projection !== undefined,
  limit: (relation) => relation.limit !== undefined,
  offset: (relation) => relation.offset !== undefined,
  distinct: (relation) => relation.distinct,
  ordered: (relation) => relation.orderBy.length > 0,
  aggregated: (relation) => relation.aggregated,
};

const UNMERGED: readonly RelationFlag[] = [
  "limit",
  "offset",
  "distinct",
  "aggregated",
];

function IsUnmerged(relation: Relation): boolean {
  return (
    relation.fenced === true ||
    relation.overUnmerged === true ||
    HasFlag(relation, UNMERGED)
  );
}

/** Whether any of the flags is set on the relation. */
export function HasFlag(
  relation: Relation,
  flags: readonly RelationFlag[],
): boolean {
  return flags.some((flag) => FLAG_PREDICATES[flag](relation));
}
