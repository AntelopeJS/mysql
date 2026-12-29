import type {
  CatalogInfo,
  ColumnDescription,
  EstimateSource,
  RelationKind,
} from "@antelopejs/interface-database-catalog";

import type { Row } from "../connection";
import type { Sql } from "../statement";
import type { SqlType } from "../implementations/database/types";
import type { Ordering } from "../implementations/database/json";

/**
 * The native types external mode tells apart, each standing for the engine types it reads alike. A
 * column whose type is in none of them is refused at registration, whatever it is declared as.
 */
export type NativeFamily =
  | "text"
  | "enum"
  | "set"
  | "rendered"
  | "bool"
  | "int"
  | "bigint"
  | "decimal"
  | "float"
  | "double"
  | "date"
  | "datetime"
  | "timestamp"
  | "json"
  | "array";

/** One column of a relation the adapter did not create, as the engine's catalog describes it. */
export interface CatalogColumn {
  readonly name: string;
  /** The column's full type, modifiers included, e.g. `varchar(200)` or `decimal(12,2) unsigned`. */
  readonly native: string;
  /** The type's bare name, e.g. `varchar`. */
  readonly dataType: string;
  /** The schema that holds the type, on an engine whose schemas hold types. */
  readonly typeSchema: string | null;
  /** The type two columns share when the server compares them as they are, without a conversion. */
  readonly compared: string;
  /** The bare name of an array's element type. */
  readonly element: string | null;
  readonly notNull: boolean;
  readonly hasDefault: boolean;
  /** The expression the server evaluates for a default, where the default is one. */
  readonly defaultExpression: string | null;
  readonly generated: boolean;
  /** Whether the server numbers the column, and whether a write may give it a value all the same. */
  readonly identity: ColumnDescription["identity"];
  readonly comment: string | null;
  /** An enum's labels, in their sort order. */
  readonly enumLabels: readonly string[] | null;
  /** A text column's character set and collation, which a value compared with it or written to it is converted into. */
  readonly charset: string | null;
  readonly collation: string | null;
}

/** An index of a relation; `columns` is empty when any part is an expression. */
export interface CatalogIndex {
  readonly name: string;
  readonly primary: boolean;
  readonly unique: boolean;
  /** Every part is a column, and the index is visible to the optimizer. */
  readonly total: boolean;
  readonly notNull: boolean;
  /** Whether it serves a read by its leading columns. */
  readonly serves: boolean;
  readonly columns: readonly string[];
}

/** A relation by its schema and its name, spelled as the listing of the relations answers them. */
export interface NamedRelation {
  readonly schema: string;
  readonly name: string;
}

/** What the account may do with a relation, however the privileges reached it. */
export interface RelationAccess extends NamedRelation {
  /** The account may SELECT every column, however the privilege reached it. */
  readonly readable: boolean;
  /** The account may SELECT some of its columns, which does not make it readable. */
  readonly someColumns: boolean;
  /** The account may INSERT into every column; false on a relation it cannot read. */
  readonly insert: boolean;
  /** The account may UPDATE every column; false on a relation it cannot read. */
  readonly update: boolean;
  /** The account may DELETE rows; absent where only {@link PreparedAccess} tells. */
  readonly delete?: boolean;
}

export interface RelationRow extends RelationAccess {
  readonly kind: RelationKind;
  /** The rows the server itself says the relation holds, absent for a relation it keeps no count of. */
  readonly counted?: { readonly rows: number; readonly source: EstimateSource };
  readonly comment: string | null;
  /**
   * Whether an insert of several rows is undone whole when it fails, and numbers in one run the rows
   * it leaves to the server. Absent on an engine whose tables are all alike.
   */
  readonly insertsTogether?: boolean;
}

/** A declared foreign key, its columns in key order. */
export interface ReferenceRow {
  readonly name: string;
  readonly fromRelation: string;
  readonly fromColumns: readonly string[];
  readonly toRelation: string;
  readonly toColumns: readonly string[];
}

/**
 * Statements that tell what an account may do where the catalog does not, by whether the server
 * takes them: they are only prepared, and never run.
 */
interface PreparedAccess {
  /**
   * Reads every column of a relation: the server refuses it when the account may not SELECT some
   * column, including one the catalog's columns omit because the account holds no privilege on it
   * at all.
   */
  selection(schema: string, table: string): Sql;
  /**
   * Deletes every row of a relation: the server refuses it when the account may not delete from
   * the relation, which no column privilege tells.
   */
  deletion(schema: string, table: string): Sql;
  /**
   * Creates a table in a schema: the server refuses it when the account may not create tables
   * there, whether or not the name is taken.
   */
  creation(schema: string): Sql;
}

/** A statement about every relation it is given, whose rows each name their relation by its `place` in that list. */
export type ReadOfRelations = (relations: readonly NamedRelation[]) => Sql;

/** Reads the engine's catalog and parses what it answers into the shapes above. */
export interface ExternalCatalogSyntax {
  /** Every relation in `schemas`, or in every schema but the engine's own when absent. */
  relations(schemas: readonly string[] | undefined): Sql;
  /** The relations named `schema.name`. */
  namedRelations(names: readonly string[]): Sql;
  readonly parseRelation: (row: Row) => RelationRow;
  /**
   * The relations `relations` lists, with what the account may do and nothing else: no kind, row
   * estimate or comment, which MariaDB opens every table to read.
   */
  access(schemas: readonly string[] | undefined): Sql;
  readonly parseAccess: (row: Row) => RelationAccess;
  readonly columns: ReadOfRelations;
  readonly parseColumn: (row: Row) => CatalogColumn;
  /**
   * Where the catalog's columns cannot tell a JSON column, the statement whose answer names the
   * relation's JSON columns, and how. MariaDB keeps JSON in a `longtext` column checked by
   * `json_valid`, which its catalog shows only an account granted the whole schema.
   */
  readonly jsonColumns?: {
    /** Set to 1 where a statement reads one relation, whose rows then need no `place`. */
    readonly atOnce?: 1;
    readonly read: ReadOfRelations;
    parse(rows: readonly Row[]): ReadonlySet<string>;
  };
  readonly indexes: ReadOfRelations;
  /** The indexes of one relation. */
  parseIndexes(rows: readonly Row[]): CatalogIndex[];
  /** Foreign keys out of and into each relation: one between two of the relations is answered for both. */
  readonly references: ReadOfRelations;
  /** The foreign keys of one relation. */
  parseReferences(rows: readonly Row[]): ReferenceRow[];
  /** Absent where the catalog itself tells everything an account may do. */
  readonly prepared?: PreparedAccess;
  info(): Sql;
  parseInfo(row: Row): Omit<CatalogInfo, "engine">;
  /** The optimizer's row estimate for reading a relation whole. */
  plannedRows(schema: string, table: string): Sql;
  parsePlannedRows(rows: readonly Row[]): number | null;
}

/** Turns the other operand of a comparison, read as the declared kind, into the column's own type. */
export type Conversion = (other: Sql, operator: Ordering) => Sql;

/** A constant a write gives a column, before it reaches the server, tagged with what it is. */
export type CheckedValue =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "date"; readonly value: Date };

/** Why a value cannot be held by a column, or nothing when it can. */
export type ValueCheck = (value: CheckedValue) => string | undefined;

/**
 * How a column is read as one declared kind, compared, aggregated and written.
 *
 * `value` is the column read as the kind; `conversion` lets a comparison keep the column bare, so
 * the client's index serves it; `numeric` lets an aggregate read the column itself, exactly;
 * `writing` brings a written value into the column's type, absent for a column no write assigns,
 * whose reason `readOnly` gives; `check` and `valid` are what a written constant must pass before
 * the statement runs.
 */
export interface ColumnReading {
  readonly family: NativeFamily;
  readonly value: (column: Sql) => Sql;
  /**
   * Whether writing `incoming` over the column leaves what a read of it answers as `stored` reads,
   * NULL equal to NULL: at the precision a read answers, text code point for code point, and an
   * enum by the label the column would store.
   */
  readonly unchanged: (stored: Sql, incoming: Sql) => Sql;
  /**
   * Where the column holds a value its read answers, for a column that can hold one it reads as
   * absent: a comparison through the bare column holds only there.
   */
  readonly present?: (column: Sql) => Sql;
  readonly lossy?: string;
  readonly conversion?: Conversion;
  /** The column as an aggregate reduces it without drifting; absent where it reads a double. */
  readonly exact?: (column: Sql) => Sql;
  readonly writing?: (value: Sql) => Sql;
  /**
   * A value as a write stores it over what the column holds, which fails the statement for a NULL over
   * a value that a read cannot answer: the caller may have read that value as no value. Absent for a
   * column whose every value a read answers.
   */
  readonly overwriting?: (column: Sql, written: Sql) => Sql;
  /**
   * A written value of a key column as the column holds it: rounded, cut, and compared as the column
   * is. Only for an engine whose insert does not answer the row, which is then read back by its key.
   */
  readonly held?: (value: Sql) => Sql;
  /** The value of the column's default, on an engine whose `UPDATE` has no `DEFAULT` to name it by. */
  readonly initial?: Sql;
  /**
   * What the column reads where it holds its default. Absent for a column without one, and for a
   * default that takes a value of a sequence each time it is evaluated, which no column holds yet.
   */
  readonly defaultRead?: (column: Sql) => Sql;
  readonly readOnly?: string;
  readonly check?: ValueCheck;
  /** Whether the server can bring a value into the column's type, which it answers without failing. */
  readonly valid?: (value: Sql) => Sql;
}

/** The engine's type policy: which column types read as which declared kinds, and how. */
export interface ExternalTypeSyntax {
  family(column: CatalogColumn): NativeFamily | undefined;
  /** The column read as `kind`, or nothing for a pairing registration refuses. */
  reading(kind: SqlType, column: CatalogColumn): ColumnReading | undefined;
  /** The column read as the text `_id` is built from, or nothing when it cannot serve as a key. */
  keyReading(column: CatalogColumn): ColumnReading | undefined;
  /** The kind a generator proposes first for a column, or nothing for a type no field reads. */
  proposed(column: CatalogColumn): SqlType | undefined;
  /** Whether a column holds bytes, which a sample answers by their length only. */
  binary(column: CatalogColumn): boolean;
  /** A value at the precision a read of `kind` answers it, which is what "unchanged" means. */
  asRead(kind: SqlType, value: Sql): Sql;
  /** A composite key's `_id`: its parts' texts, as the text of one JSON array. */
  compositeId(parts: readonly Sql[]): Sql;
  /**
   * The parts of a composite `_id`, each its text; every part is SQL NULL when `id` is not the
   * text of a JSON array of exactly `width` strings, and never an error.
   */
  idParts(id: Sql, width: number): Sql[];
}

/** What a failed write means, in terms a caller acts on without reading the engine's errnos. */
export type ExternalFailureKind =
  | "invalid"
  | "missing"
  | "duplicate"
  | "reference"
  | "referenced"
  | "check"
  | "forbidden";

/** A failed write as {@link ExternalSyntax.failure} reads it off the server's error. */
export interface ExternalFailure {
  readonly kind: ExternalFailureKind;
  readonly code: string;
  readonly column?: string;
  readonly constraint?: string;
  /** What the server says of the row it refused. */
  readonly detail: string;
}

/** How a measure reads a share of a table too large to read whole. */
export type SamplingSyntax =
  | {
      readonly kind: "blocks";
      /** What follows the table's alias to read about `percent` of its blocks, the same ones every time. */
      clause(percent: number): Sql;
    }
  | {
      readonly kind: "rows";
      /** A filter keeping about one row in `every`, the same rows every time, chosen by `key`. */
      byKey(key: Sql, every: number): Sql;
      /** A filter keeping about `share` of the rows, for a relation with no key to sample by. */
      randomly(share: number): Sql;
    };

/** The statements a profile's read-only session runs, and the errors that mean it ran out of time. */
export interface ExternalMeasureSyntax {
  /**
   * Opens a read-only transaction whose reads stop after `timeoutMs`, where the server counts the
   * time, and wait for no lock long.
   */
  open(timeoutMs: number): readonly Sql[];
  readonly close: Sql;
  /** Whether `close` undoes what `open` set, so the connection is as the pool lent it. */
  readonly restores: boolean;
  /**
   * What holds a measure apart from the others of its transaction, on an engine where a failed
   * statement ends the transaction; absent where the next statement runs all the same.
   */
  readonly savepoint?: {
    readonly open: Sql;
    readonly release: Sql;
    readonly rollback: Sql;
  };
  /** The code a failed measure answers with, and whether it means the measure ran out of time. */
  failure(error: Error): { readonly code: string; readonly timeout: boolean };
  readonly sampling: SamplingSyntax;
  /** A column's value as the type the engine orders, groups and aggregates it by. */
  ordered(column: CatalogColumn, value: Sql): Sql;
  /** Characters in a text. */
  length(text: Sql): Sql;
  /** Bytes in a binary value. */
  bytes(value: Sql): Sql;
  /** An instant's UTC calendar month, `YYYY-MM`. */
  month(instant: Sql): Sql;
}

/** External mode's engine syntax: the catalog, the type policy, write failures and measures. */
export interface ExternalSyntax {
  readonly engine: string;
  readonly catalog: ExternalCatalogSyntax;
  readonly types: ExternalTypeSyntax;
  readonly measures: ExternalMeasureSyntax;
  /**
   * A failed external write as what it means, or nothing for an error that means none of these.
   * `isDelete` tells an engine whose errors do not say it which side of a foreign key failed.
   */
  failure(error: Error, isDelete: boolean): ExternalFailure | undefined;
}
