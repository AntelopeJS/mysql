import type { Dialect } from "../../dialect";
import type { Conversion } from "../../dialect/external";
import type { ConstantJson } from "../../dialect/sql-types";
import type { ListMember } from "./member";
import type { KeyColumn, ValueKey } from "./paths";
import { BOOL, FLOAT, type SqlType, TEXT, TIMESTAMP } from "./types";
import { Identity, type Sql, ident, join, sql } from "../../statement";

export type { ConstantJson } from "../../dialect/sql-types";

/**
 * A key column that holds the value a {@link Compiled} reads, as a comparison can use it: by name,
 * at the alias of the row it belongs to. A `prefix` key holds the value's first `width`
 * characters, so a comparison served by it also tests the value itself.
 *
 * `rows` says where the column holds the value: on `every` row, or only on the rows where the
 * column is `set`. A value that falls back to a default is the read the column keys wherever that
 * read is present, and the column is NULL wherever the default stands in, so a bound through it
 * keeps the rows it is NULL on.
 */
export interface KeyReference {
  readonly column: Sql;
  readonly key: KeyColumn;
  readonly rows: "every" | "set";
  /**
   * The equalities that pin the columns an index holds ahead of `column` to the one kind of value
   * the column orders: for a value key's number column, the tag of numbers or of booleans.
   */
  readonly pins: readonly Equality[];
  /**
   * The rank whose tag every value `column` holds of the kind compared leads with, for a value key's
   * text column: the compared operand is tagged the same way, and an ordering stays within the rank.
   */
  readonly tag?: number;
  /** Where the value is absent, which a key `set` only on some rows keeps. */
  readonly absent: Sql;
}

/** A column equal to a value, one part of the bound a key column narrows rows by. */
export interface Equality {
  readonly column: Sql;
  readonly value: Sql;
}

/** Equalities as one conjunction, which a list of keys and a pinned bound both spell. */
export function Equal(equalities: readonly Equality[]): Sql {
  return join(
    equalities.map(({ column, value }) => sql`${column} = ${value}`),
    sql` AND `,
  );
}

/**
 * The columns of a value key at the alias of the row it belongs to, which a selection by the value
 * of no declared type it keys is narrowed through, and which order it.
 */
export interface ValueReference {
  readonly text: Sql;
  readonly number: Sql;
  readonly key: ValueKey;
}

/**
 * The physical column of a table's own row a JSON read starts from, as the key columns see it.
 * `keys` are the table's key columns at the row's alias, which only the table itself has, not a
 * subselect that left them out, and `values` its value keys among them. `elements` are the columns
 * a multi-valued index is built over.
 */
export interface RowColumn {
  readonly alias: string;
  readonly keys: readonly KeyColumn[];
  readonly values: readonly ValueKey[];
  readonly elements: readonly string[];
  readonly source: string;
}

/**
 * Where a value read out of JSON comes from: a document and the path of keys below it. Carried while
 * the value is still that read, so a read of one more key reads the longer path from the document
 * in one step, and a read of a table's own `column` that lands on what a key column holds can name
 * the key column instead.
 */
export interface ValuePath {
  readonly document: Sql;
  readonly path: readonly string[];
  readonly column?: RowColumn;
}

export interface Compiled {
  sql: Sql;
  type: SqlType;
  /** The key column holding this value, where a declared index keys on it. */
  key?: KeyReference;
  /** The document and JSON path this value reads, while it is still exactly that read. */
  path?: ValuePath;
  /**
   * The document and JSON path a default stands in for: this value is that read on every row where
   * the read is present, and the default elsewhere.
   */
  defaulted?: ValuePath;
  /**
   * Texts of a JSON value, or of text read out of one, each in one read: wherever the value is a
   * string, or the text is not SQL NULL, one of them is that text. The typed read of a string reads
   * the value twice, to test its kind and to take its text.
   */
  texts?: readonly Sql[];
  /**
   * Set on a value read through a computed key, and on a fixed member read of one. Its text read
   * spells it twice, so a reader of its text holds it once; a chain of computed keys then grows
   * the statement linearly.
   */
  computed?: true;
  /**
   * A condition true on exactly the rows where `sql` is true, and cheaper to evaluate; it may be
   * false where `sql` is SQL NULL, so only a reader of the truth alone, such as a `WHERE`, takes it.
   */
  holds?: Sql;
  /**
   * The condition `sql` is the truth of, where the value was compiled from one. A reader of the
   * truth takes it, since an engine without a boolean type spells the two differently.
   */
  condition?: Sql;
  /** The column this value is read from converted, which a comparison narrows its rows through. */
  stored?: StoredColumn;
  /** The column underneath, in its own type, where `sql` reads it converted (external relations only). */
  native?: NativeOperand;
  /** Whether `sql` is a column underneath, which its database compares its own way. */
  isNative?: true;
  /** What `sql` was assembled from, where it is a document or a list literal with a member. */
  parts?: CompiledParts;
  /** The list `sql` binds, where the value is one the caller wrote. */
  list?: ListMember;
  /** Set on a list a stage built, for the next stage to read without the test around it. */
  built?: BuiltList;
  /** Set on a document that is an object on every row. */
  object?: true;
  /** What such a document was merged from, where the name of every member laid over it is known. */
  laid?: LaidMembers;
}

/** A list that is an array wherever `when` holds, and is not to be read elsewhere. */
export interface BuiltList {
  readonly sql: Sql;
  readonly when: Sql;
}

/** An object, and the members one `merge` or several in a row lay over it, the last of a name kept. */
export interface LaidMembers {
  readonly over: Compiled;
  readonly members: ReadonlyMap<string, Compiled>;
  /** Every value laid, in order, those a later one of the same name replaced among them. */
  readonly values: readonly Compiled[];
  /**
   * Whether a query nested in a value laid reads a member laid before it. A sort by a member would
   * spell that query many times over, so the rows are sorted by the merged object instead.
   */
  readonly readByQuery: boolean;
}

/** The members of a document or a list literal, each still in its own type. */
interface CompiledParts {
  /** The key of each value of a document; absent for a list. */
  readonly names?: readonly string[];
  readonly values: readonly Compiled[];
  /** The same literal assembled from other values, given in the same order. */
  readonly rebuild: (values: readonly Compiled[]) => Compiled;
}

/** The values a literal is built of, however deep, or the value itself where it is no literal. */
export function LeavesOf(value: Compiled): Compiled[] {
  return value.parts ? value.parts.values.flatMap(LeavesOf) : [value];
}

/** A literal with each of its {@link LeavesOf} read another way. */
export function OverMembers(
  value: Compiled,
  read: (member: Compiled) => Compiled,
): Compiled {
  const { parts } = value;
  return parts
    ? parts.rebuild(parts.values.map((member) => OverMembers(member, read)))
    : read(value);
}

/**
 * A column that holds a value as is wherever `present` is true, the value being SQL NULL elsewhere.
 * `present` and an equality on `column` are false where the value's own equality is SQL NULL, so
 * only a reader of the truth alone takes them.
 */
interface StoredColumn {
  readonly column: Sql;
  readonly present: Sql;
}

/**
 * A column of a relation the adapter did not create, as a comparison can use it without converting
 * it, which is what keeps the database's own indexes serving the comparison.
 *
 * `sql` is the bare column, or a row of them for a composite key, and `order` the columns a sort
 * names one by one. `bind` converts the other operand, already read as the column's declared kind,
 * into the column's own type for `operator`, so that a value the type cannot hold matches nothing
 * rather than failing the statement. `numeric` says an aggregate may read the column directly,
 * which an exact type such as `DECIMAL` or `BIGINT` needs to sum without drifting. `type` is the
 * column's native type: two operands of one type compare bare. `present` is where the column holds
 * a value a read answers, for a column that may hold one a read answers as absent, such as a zero
 * date: a comparison through the bare column holds only there. `lookup` is set where an index of the
 * database leads with the column: the bare columns of the relation's key, none where it has no key.
 */
export interface NativeOperand {
  readonly sql: Sql;
  readonly order: readonly Sql[];
  readonly bind: Conversion;
  readonly numeric: boolean;
  readonly type: string;
  readonly present?: Sql;
  readonly lookup?: readonly Sql[];
}

const partsByRow = new WeakMap<Sql, readonly Sql[]>();

/** Several values as one row, whose {@link PartsOf} an engine that compares no rows takes one by one. */
export function RowOf(parts: readonly Sql[]): Sql {
  const row = sql`(${join(parts, sql`, `)})`;
  partsByRow.set(row, parts);
  return row;
}

export function PartsOf(row: Sql): readonly Sql[] | undefined {
  return partsByRow.get(row);
}

/** References a column of an aliased relation; the single spelling every compiled fragment uses. */
export function QualifiedColumn(alias: string, column: string): Sql {
  return sql`${ident(alias)}.${ident(column)}`;
}

/**
 * Whether a compiled fragment reads a column of an aliased relation. Every fragment spells a column
 * through {@link QualifiedColumn}, so the fragment's identity holds the column's exactly where it
 * reads the column.
 */
export function ReadsColumn(
  fragment: Sql,
  alias: string,
  column: string,
): boolean {
  return Identity(fragment).includes(Identity(QualifiedColumn(alias, column)));
}

/** Whether a compiled fragment reads any column of an aliased relation. */
export function ReadsRelation(fragment: Sql, alias: string): boolean {
  return Identity(fragment).includes(Identity(sql`${ident(alias)}.`));
}

/** A bound text. */
export function TextParam(dialect: Dialect, value: string): Compiled {
  return { sql: dialect.sql.scalar.bind.text(value), type: TEXT };
}

/** A bound number, read as a double. */
export function NumberParam(dialect: Dialect, value: number): Compiled {
  return { sql: dialect.sql.scalar.bind.float(value), type: FLOAT };
}

/** A condition as a boolean value, and the cheaper condition that stands for it, if any. */
export function Truth(dialect: Dialect, condition: Sql, holds?: Sql): Compiled {
  return {
    sql: dialect.sql.scalar.logic.truth(condition),
    type: BOOL,
    condition,
    holds,
  };
}

/** A bound boolean. */
export function BooleanParam(dialect: Dialect, value: boolean): Compiled {
  return { sql: dialect.sql.scalar.bind.bool(value), type: BOOL };
}

/** A bound instant. */
export function InstantParam(dialect: Dialect, value: Date): Compiled {
  return { sql: dialect.sql.scalar.bind.timestamp(value), type: TIMESTAMP };
}

/** A JSON document bound whole, of the type the caller read off it. */
export function JsonParam(
  dialect: Dialect,
  value: ConstantJson,
  type: SqlType,
): Compiled {
  return { sql: dialect.sql.scalar.bind.json(value), type };
}
