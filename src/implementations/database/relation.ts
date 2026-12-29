import assert from "node:assert";

import type { Dialect } from "../../dialect";
import { IsQualifiedName, type Sql, sql } from "../../statement";
import type { SqlType } from "./types";
import type { TablePlan } from "./plan";
import type { TableModel } from "./fields";
import { type Compiled, QualifiedColumn } from "./sql";
import { SortTerms } from "./json";
import {
  AliasedColumns,
  ColumnRowSource,
  type IndexedValue,
  JsonRowSource,
  LoggedColumns,
  NamedField,
  type RowSource,
} from "./row-source";
import { ExternalRowSource } from "./external-row-source";
import { ID_COLUMN } from "./utils";

/** The single column a value-mode relation projects, and the key its rows are decoded from. */
export const OUTPUT_COLUMN = "value";

type IndexResolver = (name: string) => string[];
type ScanNotice = (name: string) => void;

/**
 * What the relation still knows about the table it reads.
 *
 * Present only while the pipeline is row-shaped, its rows the table's rows whether read as columns
 * or as the documents a walk reads back: a stage that reshapes the output drops it, and its
 * absence is what makes a later write illegal rather than a flag somebody has to check.
 */
export interface TableOrigin {
  schemaId: string;
  tableId: string;
  model: TableModel;
  /** The table's physical layout: its name, key columns and indexes. */
  plan: TablePlan;
  index: IndexResolver;
  /** Told when a `CROSS_INSTANCE` read scans by an index name; absent where nobody is listening. */
  crossInstanceScan?: ScanNotice;
}

export interface OrderTerm {
  sql: Sql;
  descending: boolean;
  /** The name `orderBy` sorted by, where it did, which reads the term again at another alias. */
  readonly sortedBy?: SortedBy;
  /** Whether the term only settles the order of rows that tie on every term `orderBy` sorted by. */
  readonly breaksTie?: true;
}

/** A term's name, and its place among the terms {@link SortedTerms} answers for that name. */
export interface SortedBy {
  readonly name: string;
  readonly part: number;
  /**
   * Whether the engine sorts by the term's whole value: a number, a truth or an instant. MariaDB
   * sorts a text or a JSON value by its leading characters only, and fewer of them where the sort
   * takes a `LIMIT`, so two values that share them sort as equal there and differ in a comparison.
   */
  readonly whole: boolean;
}

/** The kinds of value the engine sorts by whole. */
const WHOLE_SORT_KINDS: ReadonlySet<SqlType["kind"]> = new Set([
  "float",
  "bool",
  "timestamp",
]);

/**
 * What a single-row relation answers with when it read no row: `null` everywhere but `get`, which
 * the contract asserts answers `undefined` for a row that is not there.
 */
type AbsentValue = null | undefined;

/**
 * An unrendered `SELECT`, and the accumulator the pipeline folds over.
 *
 * `from` is already-rendered FROM text — a table, a parenthesised subselect or a union — so the
 * three cases share one spelling, with `alias` always emitted. `projection` discriminates the two
 * output modes: absent selects the physical columns and decodes rows, present selects one
 * {@link OUTPUT_COLUMN} and decodes values.
 *
 * `crossInstance` is the root's instance scope reduced to the one fact a stage can act on: whether
 * `_id` alone still names one row.
 *
 * `limit` and `offset` are row counts known when the statement is compiled: the engine takes only
 * a constant or a bound value there.
 */
export interface Relation {
  dialect: Dialect;
  from: Sql;
  alias: string;
  /** The join clauses, already rendered, in the order they follow the `FROM`. */
  joins: Sql[];
  /** The conjuncts of the `WHERE`, each already parenthesised by whoever pushed it. */
  where: Sql[];
  groupBy: Compiled[];
  /** The conjuncts of the `HAVING`, each already parenthesised, over the groups of `groupBy`. */
  having?: Sql[];
  orderBy: OrderTerm[];
  limit?: number;
  offset?: number;
  distinct: boolean;
  single: boolean;
  /** Whether a single relation answers its row whatever the tables hold, as an aggregate does. */
  alwaysAnswers?: true;
  /**
   * Whether a filter compares `_id` with one value, so the block reads at most one row of its
   * instance. Only the join planner reads it: no clause the statement renders depends on it.
   */
  idBound: boolean;
  absent: AbsentValue;
  aggregated: boolean;
  crossInstance: boolean;
  /**
   * Whether this block locks the rows it reads exclusively, as the read a write targets does. Only
   * the block that reads the table carries it: a wrap starts a fresh block over a derived table,
   * which has no rows to lock.
   */
  locked: boolean;
  source: RowSource;
  projection?: Compiled;
  origin?: TableOrigin;
  /**
   * The table the adapter owns, while `from` names it rather than a subselect or a walk. Set by the
   * root, and kept by every stage that keeps `from`, whatever it projects.
   */
  table?: TableOrigin;
  /**
   * Set where a stage nested the table a write reads: that table alone, under every condition of the
   * query and none of its bounds, so that the write can test the conditions on the row it writes.
   */
  written?: Relation;
  /** The plain projection the relation yields — see {@link SetPlainProjection}. */
  plain?: PlainProjection;
  /** The projection, where a `map` built it as a document whose members are known. */
  mappedRecord?: Compiled;
  /** The columns that tell each of the rows from every other, set where the query pages sorted rows. */
  rowKey?: readonly Sql[];
  /**
   * What follows the table's alias to read its rows through an index that holds them in the order of
   * every term, the ones that break ties included, which the statement leaves out where it has it.
   */
  readThrough?: Sql;
  /** Whether the block is kept apart from the statement that reads it, as {@link Fenced} decides. */
  fenced?: true;
  /**
   * Whether `from` is a derived table no engine merges into the statement that reads it, or merges
   * one that is.
   */
  overUnmerged?: true;
  /** How many computed projections the engine merges into this select, each read from the one below. */
  computedBelow?: number;
  /**
   * How many of the stages still to come compute a value ahead of one that may answer before every
   * row is read, as a `slice` does. None where the query reads every row.
   */
  computedBeforeStop?: number;
  /**
   * Whether `from` reads a column of a query outside the statement, as a feed's side holds the
   * image of the logged event its poll selects. Kept by every stage that keeps the relation's rows,
   * walked back or not, so a wrap of them reads that column where the engine can.
   */
  readsOuterRow?: true;
}

type RelationSeed = Pick<
  Relation,
  "dialect" | "from" | "alias" | "source" | "projection" | "origin"
>;

function NewRelation(seed: RelationSeed): Relation {
  return {
    ...seed,
    joins: [],
    where: [],
    groupBy: [],
    orderBy: [],
    distinct: false,
    single: false,
    idBound: false,
    absent: null,
    aggregated: false,
    crossInstance: false,
    locked: false,
  };
}

/** The table a row-mode relation reads, for the select list and the decoder that pair with it. */
export function RequireOrigin(relation: Relation): TableOrigin {
  const origin = relation.origin;
  assert(origin, "A row-mode relation must carry the origin of its table");
  return origin;
}

/** One named part of what an index name addresses. */
export interface IndexedMember extends IndexedValue {
  name: string;
}

/**
 * What an index name addresses, part by part, in the order the index declares its fields.
 *
 * A declared index on a relation that reads its table is read through the index's own key parts,
 * so a comparison names the key column its index is built on and a sort orders by it. Anything
 * else — a name that is not an index, or a relation that no longer knows its table — reads each
 * field as a {@link NamedField}, which is what keeps `map(…).orderBy("age")` working and sorts
 * `orderBy("title.fr")` by the nested value.
 */
export function IndexColumns(
  relation: Relation,
  name: string,
): IndexedMember[] {
  const origin = relation.origin;
  const planned = origin?.plan.indexes.find(
    (index) =>
      index.id === name && index.parts.some(({ kind }) => kind === "instance"),
  );
  const source = relation.source;
  if (planned && source instanceof ColumnRowSource) {
    return planned.parts.flatMap((part) =>
      part.kind === "instance"
        ? []
        : [{ name: part.field, ...source.indexed(part) }],
    );
  }
  const fields = origin ? origin.index(name) : [name];
  return fields.map((field) => {
    const value = NamedField(relation.dialect, source, field);
    return { name: field, value, order: SortTerms(relation.dialect, value) };
  });
}

/**
 * {@link IndexColumns} for the stages that scan by the index — `getAll`, `between` and `orderBy` —
 * which is what a table's origin hears about when the read spans every instance.
 */
export function ScanColumns(relation: Relation, name: string): IndexedMember[] {
  if (relation.crossInstance) {
    relation.origin?.crossInstanceScan?.(name);
  }
  return IndexColumns(relation, name);
}

/**
 * The terms that sort by an index or field: a declared index's key parts, key columns included,
 * so its index serves the order, and an external relation's column by its native column or
 * columns, in the column's own order.
 */
export function SortedTerms(
  members: readonly IndexedMember[],
  name: string,
  descending: boolean,
): OrderTerm[] {
  return members
    .flatMap((column) =>
      (column.value.native?.order ?? column.order).map((sql) => ({
        sql,
        whole: WHOLE_SORT_KINDS.has(column.value.type.kind),
      })),
    )
    .map(({ sql, whole }, part) => ({
      sql,
      descending,
      sortedBy: { name, part, whole },
    }));
}

/**
 * Where a row-mode relation reads its columns: the table itself, whose key columns it can name, a
 * subselect over it, which selected the stored columns only, or the table itself with each value as
 * such a subselect holds it.
 */
export type TableReads = "table" | "output" | "held";

/** A row-mode relation over a table, or over a subselect that selected one's rows. */
export function TableRelation(
  dialect: Dialect,
  from: Sql,
  alias: string,
  origin: TableOrigin,
  reads: TableReads = "table",
): Relation {
  return NewRelation({
    dialect,
    from,
    alias,
    source: TableSource(dialect, alias, origin, reads),
    origin,
  });
}

/**
 * The table a block reads, under its conditions and none of its bounds. A condition added to it
 * compares the values that one on a subselect over the block would.
 */
export function WrittenRow(block: Relation): Relation {
  const { dialect, from, alias, where } = block;
  const origin = RequireOrigin(block);
  return {
    ...TableRelation(dialect, from, alias, origin, "held"),
    where: [...where],
  };
}

/**
 * The row source of a table relation. An external relation's subselect holds every value under
 * its field name rather than the native column a table read converts, so `reads` tells the two
 * apart; a table the adapter owns keeps its physical names through a subselect but not its key
 * columns.
 */
function TableSource(
  dialect: Dialect,
  alias: string,
  origin: TableOrigin,
  reads: TableReads,
): RowSource {
  if (origin.model.external) {
    return new ExternalRowSource(dialect, alias, origin.model, reads);
  }
  const keys =
    reads === "table"
      ? {
          alias,
          columns: origin.plan.keyColumns,
          values: origin.plan.valueKeys,
          elements: origin.plan.elementColumns,
        }
      : undefined;
  return new ColumnRowSource(
    dialect,
    AliasedColumns(alias),
    origin.model,
    keys,
  );
}

/**
 * A row-mode relation over one logged image, which `row` addresses: the side of a change event a
 * feed's stages are folded over. It reads no key column, since an image holds none.
 */
export function LoggedRelation(
  dialect: Dialect,
  from: Sql,
  alias: string,
  row: Sql,
  origin: TableOrigin,
): Relation {
  return {
    ...NewRelation({
      dialect,
      from,
      alias,
      source: new ColumnRowSource(
        dialect,
        LoggedColumns(dialect, row, origin.model),
        origin.model,
      ),
      origin,
    }),
    readsOuterRow: true,
  };
}

/**
 * A value-mode relation over already-rendered FROM text whose single output column is
 * {@link OUTPUT_COLUMN} — what a wrapped projection and a union both produce.
 */
export function ValueRelation(
  dialect: Dialect,
  from: Sql,
  alias: string,
  type: SqlType,
): Relation {
  const projection: Compiled = {
    sql: QualifiedColumn(alias, OUTPUT_COLUMN),
    type,
  };
  return ProjectedRelation(
    dialect,
    from,
    alias,
    projection,
    new JsonRowSource(dialect, projection),
  );
}

/** A value-mode relation over already-rendered FROM text, whose rows yield `projection` and are read through `source`. */
export function ProjectedRelation(
  dialect: Dialect,
  from: Sql,
  alias: string,
  projection: Compiled,
  source: RowSource,
): Relation {
  return NewRelation({ dialect, from, alias, source, projection });
}

/**
 * Moves the relation into value mode, addressing the projection for every later stage. Does not
 * wrap: the caller has already called `Prepare`, which keeps the wrap decision in one place.
 */
export function SetProjection(relation: Relation, value: Compiled): Relation {
  relation.projection = value;
  relation.source = new JsonRowSource(relation.dialect, value);
  relation.origin = undefined;
  relation.plain = undefined;
  relation.mappedRecord = undefined;
  return relation;
}

/** A projection that selects members of its source as they are stored. */
export interface PlainProjection {
  readonly source: RowSource;
  /** The members a `pluck` selects, by name; absent where every member is kept. */
  readonly picked?: readonly string[];
  /** The members each `without` takes away, by name. */
  readonly removed: readonly string[];
}

/**
 * Projects, and keeps the source addressable: only for a projection that *renames* its members, so
 * that the columns underneath still answer for them.
 */
export function SetPlainProjection(
  relation: Relation,
  value: Compiled,
  plain: PlainProjection,
): Relation {
  const projected = SetProjection(relation, value);
  projected.plain = plain;
  return projected;
}

/** What the relation currently yields, materialized — the operand of a field-less stage. */
export function CurrentValue(relation: Relation): Compiled {
  return relation.projection ?? relation.source.toJson();
}

/** Reads a value as an aggregate or a `GROUP BY` takes it. */
export type Lift = (value: Sql) => Sql;

/**
 * How the aggregates and the `GROUP BY` of a select read a value that is no column, on an engine that
 * refuses some there: as a column of a join, pushed to `joins` for the select to carry.
 */
export function LiftInto(
  joins: Sql[],
  dialect: Dialect,
  nextAlias: () => string,
): Lift | undefined {
  const { lift } = dialect.sql.rows;
  return (
    lift &&
    ((value) => {
      if (IsQualifiedName(value)) {
        return value;
      }
      const lifted = lift(value, nextAlias());
      joins.push(lifted.join);
      return lifted.value;
    })
  );
}

/** A column of the rows the relation reads, or a value it computes from them. */
export function RowAnchor(relation: Relation): Sql {
  return relation.table
    ? QualifiedColumn(relation.alias, ID_COLUMN)
    : CurrentValue(relation).sql;
}

/**
 * `value` read under a condition over `anchor` that always holds. An aggregate runs in the
 * innermost query whose rows its operand reads, so a value that reads no column of its own rows,
 * only a row of an enclosing query, is aggregated by that query instead unless it is tied to a
 * column of its own rows this way.
 */
export function Anchored(
  dialect: Dialect,
  anchor: Sql,
  value: Compiled,
): Compiled {
  const kept = (operand: Sql) =>
    sql`(CASE WHEN ${dialect.sql.rows.alwaysReading(anchor)} THEN ${operand} END)`;
  const { native } = value;
  return {
    sql: kept(value.sql),
    type: value.type,
    ...(native && { native: { ...native, sql: kept(native.sql) } }),
  };
}
