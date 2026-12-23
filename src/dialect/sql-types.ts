import type { Sql } from "../statement";
import type { KeyColumn } from "../implementations/database/paths";
import type { Ordering } from "../implementations/database/json";
import type { SqlType } from "../implementations/database/types";
import type { InPlaceSyntax } from "./sql-in-place-types";
import type { RowSyntax } from "./sql-row-types";
import type { TimeSyntax } from "./sql-time-types";
import type { WriteSyntax } from "./write-types";

/** The kinds of JSON value, in one vocabulary whatever names the engine gives them. */
export type JsonKind =
  | "object"
  | "array"
  | "string"
  | "number"
  | "boolean"
  | "null";

/** The kinds a scalar SQL value can be read as. */
export type ScalarKind = Exclude<SqlType["kind"], "json" | "array">;

/** JSON a statement can bind whole. */
export type ConstantJson =
  | null
  | string
  | number
  | boolean
  | ConstantJson[]
  | { [key: string]: ConstantJson | undefined };

/**
 * Bound values, typed in the statement: the driver sends an integer and a fraction as different
 * types and a boolean as an integer, so each kind is bound through its own member.
 */
export interface BindSyntax {
  text(value: string): Sql;
  float(value: number): Sql;
  bool(value: boolean): Sql;
  /** An instant; an invalid date binds SQL NULL. */
  timestamp(value: Date): Sql;
  /** A JSON document, sent whole as its text wherever the text keeps every number in it exactly. */
  json(value: ConstantJson): Sql;
}

/** One member of a document assembled from columns. `container` marks a JSON-backed member. */
export interface DocumentMember {
  readonly name: string;
  readonly value: Sql;
  readonly container: boolean;
}

/** What a walk iterates: a list's elements, an object's keys, or an object's member values. */
export type WalkKind = "elements" | "keys" | "members";

/**
 * Rows over a container's contents, in the container's own order, for a scalar subquery that
 * aggregates them. A non-container yields no row; a JSON null element reads as SQL NULL.
 */
export interface Walk {
  /** The rows as a FROM item, without the alias the walk was given. */
  readonly from: Sql;
  /** The 1-based place of a row in the container's order. */
  readonly ordinal: Sql;
  /** An element, a key as a JSON string, or a member's value. */
  readonly value: Sql;
  /**
   * The scalar subquery that reduces `operand`, computed per row, over the rows `where` keeps, or
   * over all of them.
   */
  aggregate(operand: Sql, reduce: (operand: Sql) => Sql, where?: Sql): Sql;
  /** The subquery of one column, `selected`, that answers a row per row of the walk that `where` keeps. */
  select(selected: Sql, where?: Sql): Sql;
}

/**
 * The generated columns an index keys on, on an engine that serves a read from an index only where
 * the read names an indexed column: how they are named and sized, and what each holds for the JSON
 * value it reads.
 */
export interface KeyColumnSyntax {
  /** The name of a key column over the readable `words` it reads, one per definition. */
  readonly name: (words: readonly string[], definition: string) => string;
  /** The most bytes an index key may span, `_instance` included, which bounds its text columns. */
  readonly budgetBytes: number;
  /** The most bytes one character takes in an index key. */
  readonly bytesPerChar: number;
  /**
   * What a key column of `read` holds for the value read out of its source, before it is cut to its
   * width. The column's generation expression and the compiler's read of the same value are this
   * member, so an index serves what a statement reads.
   */
  readonly held: (read: KeyColumn["read"], value: Sql) => Sql;
  /**
   * The place of each kind in the engine's own sort order of JSON values, lowest first. A value
   * key's `text` column leads with it as a tag, and a boolean's value orders it further.
   */
  readonly ranks: Readonly<Record<JsonKind, number>>;
  /**
   * What a value key's `text` column holds for a value of the kind ranked `rank`: the rank's tag,
   * followed by `text` where the kind has one. A value of a higher rank holds a greater one.
   */
  readonly tagged: (rank: number, text?: Sql) => Sql;
}

/**
 * Texts read out of JSON in one read, on an engine whose typed read of a string reads the value
 * twice.
 */
interface JsonTextSyntax {
  /**
   * The text of {@link JsonSyntax.member}'s value, as text in the session collation: a string's own
   * text, SQL NULL where the value is absent or a JSON null, and some text for any other value. One
   * read that stops at the member.
   */
  member(document: Sql, ...keys: readonly string[]): Sql;
  /**
   * The texts of a value that falls back to a default where it is absent or a JSON null, from the
   * value's texts and the default's: wherever the result is a string, one of them is its text.
   */
  orDefault(value: readonly Sql[], def: readonly Sql[]): readonly Sql[];
}

/**
 * JSON access and construction. Every value going in and coming out is a JSON value except where a
 * member says it reads or takes a scalar; SQL NULL stays SQL NULL throughout.
 */
export interface JsonSyntax {
  /**
   * The value under a path of static keys below a document, read in one step however deep: SQL
   * NULL when a key is absent or the value above it is not an object. No key is the document.
   */
  member(document: Sql, ...keys: readonly string[]): Sql;
  /** How a member's text is read in one read; absent where the typed read of a string is one already. */
  readonly texts?: JsonTextSyntax;
  /** The value under a key the statement computes as text. */
  dynamicMember(document: Sql, key: Sql): Sql;
  /** Whether a value is of the kind: SQL NULL for SQL NULL, and never an error. */
  is(value: Sql, kinds: readonly JsonKind[]): Sql;
  /** A value read as a scalar of `kind`; SQL NULL where it holds another kind. */
  as(value: Sql, kind: ScalarKind): Sql;
  /** What key columns hold; absent where an index keys on the expression a statement reads. */
  readonly keyColumns?: KeyColumnSyntax;
  /**
   * Two JSON values compared as JSON: by kind in the engine's own order of kinds, then by value, so
   * a number compares as a number however it is spelled.
   */
  compare(left: Sql, right: Sql, operator: Ordering): Sql;
  /** The sort terms that put JSON values in the order {@link JsonSyntax.compare} compares them in. */
  order(value: Sql): readonly Sql[];
  /** Whether two JSON values are equal as JSON, or both SQL NULL. */
  same(left: Sql, right: Sql): Sql;
  /**
   * A JSON value with a number in one spelling per value: `0`, `0.0` and `-0.0` read as `0`, and
   * `1` and `1.0` as `1`, which {@link JsonSyntax.same} finds equal, so a dedup that compares text
   * keeps one of them. A zero nested in an array or an object is read as 0 too where the engine's
   * dedup compares a container's text, and an engine may spell every number nested in an array in one
   * form. Any other value, SQL NULL included, stays as it is.
   */
  canonicalNumber(value: Sql): Sql;
  /** A scalar of `kind` as a JSON value. */
  of(value: Sql, kind: ScalarKind): Sql;
  /** JSON text, parsed. */
  parse(text: Sql): Sql;
  /** The canonical text of a value, which two equal values share. */
  text(value: Sql): Sql;
  /** The JSON `null`, which is a value and not SQL NULL. */
  readonly null: Sql;
  /** A JSON value, or SQL NULL where it is the JSON `null`; a string `"null"` stays itself. */
  present(value: Sql): Sql;
  /** Whether a value is SQL NULL or the JSON `null`; a string `"null"` is neither. */
  absent(value: Sql): Sql;
  readonly emptyObject: Sql;
  readonly emptyArray: Sql;
  object(entries: readonly (readonly [string, Sql])[]): Sql;
  /**
   * The text of a JSON object of the entries, each value written out on its own. Built as a value,
   * the object would nest each value one level deeper, past what the engine can write out when a
   * value already nests to its depth limit.
   */
  objectText(entries: readonly (readonly [string, Sql])[]): Sql;
  array(items: readonly Sql[]): Sql;
  /**
   * A document of named members: a member that is SQL NULL is absent, a JSON-backed member keeps
   * any null inside it, and `overflow`'s keys are merged in beside the members, which win.
   */
  document(members: readonly DocumentMember[], overflow?: Sql): Sql;
  /** The document with the keys removed; a key it does not hold is ignored. */
  removeKeys(document: Sql, keys: readonly string[]): Sql;
  /**
   * {@link JsonSyntax.removeKeys} of a value of any kind: SQL NULL where it is neither an object nor,
   * on an engine that removes the strings equal to a key from an array, an array. `alias` names the
   * derived table that holds the value, where the engine would compute it once per read otherwise.
   */
  without(value: Sql, keys: readonly string[], alias: string): Sql;
  /** The document with each key set to its JSON value, added where absent. */
  setKeys(document: Sql, entries: readonly (readonly [string, Sql])[]): Sql;
  /** Whether a document holds the key, whatever its value. */
  hasKey(document: Sql, key: string): Sql;
  /**
   * Whether a JSON array holds the element, as an index over its elements serves: a scalar of
   * `kind`, or a JSON value where no kind is named.
   */
  includes(array: Sql, element: Sql, kind?: ScalarKind): Sql;
  /** Whether a key that declares a list holds the JSON value, where the key may store a bare value instead. */
  keyHolds(key: Sql, value: Sql): Sql;
  /**
   * The array a column's multi-valued index is built on. A test that names the column through it,
   * as `includes` does, is served by the index; one that names the bare column is not.
   */
  indexedElements(column: Sql): Sql;
  /** Whether a value is truthy in JavaScript's sense; SQL NULL stays SQL NULL. */
  truthy(value: Sql): Sql;
  /**
   * Aggregates JSON elements into an array, empty rather than SQL NULL over no row, in the order of
   * `ordinal`, a distinct positive integer per row, or deduplicated, never both. A dedup is asked
   * of it only where {@link JsonSyntax.collectsDistinct} holds. Given `kept`, it collects the rows
   * that meet that condition alone.
   */
  collect(
    element: Sql,
    ordinal: Sql | undefined,
    distinct: boolean,
    kept?: Sql,
  ): Sql;
  /**
   * Whether {@link JsonSyntax.collect} deduplicates elements as a `DISTINCT` does. Where it does
   * not, a dedup collects the elements ordered by `ordinal`, a number that two elements share
   * exactly when a `DISTINCT` keeps one of them, so one element is kept per number.
   */
  readonly collectsDistinct: boolean;
  /**
   * How a nested query is answered without a derived table. Absent where a derived table reads the
   * outer row, and {@link JsonSyntax.collect} aggregates one instead.
   */
  readonly inPlace?: InPlaceSyntax;
  /** The number of elements of an array, or of members of an object. */
  length(container: Sql): Sql;
  /**
   * The element at a 0-based position of an array, counted from the end when negative; SQL NULL
   * beyond either end. The position is a number, truncated and clamped to the range an array can
   * hold. Only an array is meant to reach it.
   */
  at(array: Sql, position: Sql): Sql;
  /** An array followed by the elements of another, or by a single value; a non-array is left to the engine. */
  concatArrays(left: Sql, right: Sql): Sql;
  /**
   * Two objects merged one level deep, the right's members winning and any null kept. SQL NULL
   * where either is not an object. `alias` names the derived tables the merge holds each side in,
   * so it spells each operand once however many merges are chained.
   */
  shallowMerge(left: Sql, right: Sql, alias: string): Sql;
  /**
   * Text split at every occurrence of a non-empty separator into a JSON array of texts, the first
   * `limit` of them when given; SQL NULL for SQL NULL. An empty text is one empty piece, as in
   * JavaScript. `alias` names the derived tables, as for {@link JsonSyntax.shallowMerge}.
   */
  split(
    text: Sql,
    separator: string,
    limit: number | undefined,
    alias: string,
  ): Sql;
  /** The rows over a container's contents; `alias` names them. */
  walk(kind: WalkKind, source: Sql, alias: string): Walk;
}

/**
 * Integer arithmetic as JavaScript's bitwise operators do it. Every operand and every result is an
 * integer read through {@link Int32Syntax.read}; none of them ever fails the statement.
 */
export interface Int32Syntax {
  /** A number as `ToInt32` reads it: truncated, wrapped modulo 2^32 and signed. SQL NULL stays SQL NULL. */
  read(value: Sql): Sql;
  and(left: Sql, right: Sql): Sql;
  or(left: Sql, right: Sql): Sql;
  xor(left: Sql, right: Sql): Sql;
  not(value: Sql): Sql;
  /** `value << count`, the count taken modulo 32. */
  shiftLeft(value: Sql, count: Sql): Sql;
  /** `value >> count`, which keeps the sign. */
  shiftRight(value: Sql, count: Sql): Sql;
  /** `value >>> count`, which fills with zeros: the unsigned 32-bit result. */
  shiftRightUnsigned(value: Sql, count: Sql): Sql;
}

/** Regular expressions, in the flavour of the engine and written in JavaScript's. */
export interface RegexSyntax {
  /** Whether a number, a boolean or an instant is matched by its text, an instant's being ISO 8601. */
  readonly matchesRendering: boolean;
  /**
   * A JavaScript pattern rewritten for the engine, where the two flavours disagree on what `.`,
   * `$` and a nested class mean.
   */
  translate(pattern: string): string;
  /** Whether text matches a pattern, case-sensitively; SQL NULL where either is. */
  matches(text: Sql, pattern: Sql): Sql;
  /**
   * {@link RegexSyntax.matches} of a pattern the query states, on an engine that reads it into a test
   * of another kind.
   */
  readonly matchesLiteral?: (text: Sql, pattern: string) => Sql;
}

/** How a condition becomes a value, and a boolean value a condition, on an engine that tells them apart. */
export interface LogicSyntax {
  /** A condition as a boolean value: SQL NULL where the condition is unknown. */
  truth(condition: Sql): Sql;
  /** A boolean value as a condition, unknown for SQL NULL. */
  holds(value: Sql): Sql;
  /** A condition that is false where the one given is unknown. */
  certain(condition: Sql): Sql;
  /** A condition that holds where the one given is false or unknown. */
  untrue(condition: Sql): Sql;
  /** A condition every row meets. */
  readonly always: Sql;
  /** A condition no row meets. */
  readonly never: Sql;
}

/** Text and number readings an engine spells its own way. */
export interface ScalarSyntax {
  /**
   * A scalar converted to `kind`, as the engine's own cast does. `from` is the kind it has, and is
   * absent for a column of a type the module gives no column.
   */
  cast(value: Sql, kind: ScalarKind, from?: ScalarKind): Sql;
  readonly bind: BindSyntax;
  /** Text read as a number where it spells a decimal literal, SQL NULL otherwise. */
  parseNumber(text: Sql): Sql;
  /** A boolean as the number JavaScript reads it as, 1 or 0. */
  boolNumber(value: Sql): Sql;
  /** The remainder of two numbers with the dividend's sign; SQL NULL where the divisor is zero. */
  modulo(left: Sql, right: Sql): Sql;
  /** A number with a negative zero read as 0, where the engine's dedup tells the two apart. */
  canonicalFloat(value: Sql): Sql;
  /** A number as a JSON document answers it, which holds no NaN and no infinity: SQL NULL for either. */
  documentFloat(value: Sql): Sql;
  /** A text that compares by its characters, whatever the type and the collation it was read in. */
  exactText(value: Sql): Sql;
  /**
   * Whether two texts the module's collation orders are equal to the last character. Absent where
   * `=` says so; SQL Server's holds two texts for equal that end in another number of spaces.
   */
  readonly sameText?: (left: Sql, right: Sql) => Sql;
  /**
   * A value, or `other` where it is SQL NULL, with the value evaluated once. Absent where `COALESCE`
   * does so; SQL Server's reads its first operand twice, and nests no more than ten deep.
   */
  readonly orElse?: (value: Sql, other: Sql, kind: ScalarKind | "json") => Sql;
  /** A number truncated toward zero. */
  truncate(value: Sql): Sql;
  /** The least whole number not below a number. */
  ceiling(value: Sql): Sql;
  /** The larger of two numbers. */
  greatest(left: Sql, right: Sql): Sql;
  /** The smaller of two numbers. */
  least(left: Sql, right: Sql): Sql;
  /** The characters in a text. */
  characters(text: Sql): Sql;
  upper(text: Sql): Sql;
  lower(text: Sql): Sql;
  /** Concatenated text; never an operator that reads as a boolean. */
  concat(parts: readonly Sql[]): Sql;
  /** The first `width` characters of a text. */
  left(text: Sql, width: number): Sql;
  readonly logic: LogicSyntax;
  readonly int32: Int32Syntax;
  readonly regex: RegexSyntax;
}

/** The expression members the compiler and the writes reach. */
export interface CompilerSyntax {
  readonly json: JsonSyntax;
  readonly scalar: ScalarSyntax;
  readonly time: TimeSyntax;
  readonly rows: RowSyntax;
  readonly writes: WriteSyntax;
}
