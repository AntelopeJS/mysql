import assert from "node:assert";

import { type Sql, ident, int, join, lit, sql } from "../../statement";
import type { ExternalCatalogSyntax } from "../external";
import type { KeyedJoinSyntax } from "../sql-row-types";
import type { JsonSyntax, KeyColumnSyntax } from "../sql-types";

/** A value a one-row table holds, which the row reads back as a JSON value or as text. */
export interface Held {
  readonly name: string;
  readonly value: Sql;
  /**
   * `json` reads back a JSON value and `text` reads back text. `jsonText` reads back a JSON value
   * that the hold carries as its JSON text, so it adds no level of nesting around it.
   */
  readonly kind: "json" | "jsonText" | "text";
}

/** A member of a JSON document named by the keys of its path. */
export interface MemberPath {
  readonly document: Sql;
  /** The keys from the document to the object that holds the member; none where the document does. */
  readonly holder: readonly string[];
  /** The member's own key. */
  readonly key: string;
}

/**
 * How an engine whose JSON paths match a key only as the document spells it reads a member stored
 * under another spelling of its key, as `"caf\u00e9"` spells `café`.
 */
export interface EscapedKeys {
  /** The member, where `read` of a document, the read by the path's own spelling, is SQL NULL. */
  member(member: MemberPath, read: (document: Sql) => Sql): Sql;
  /** Whether the document holds the member, where `found` of a document, the test by the path's own spelling, is false. */
  has(member: MemberPath, found: (document: Sql) => Sql): Sql;
  /** The member under a key the statement computes as text. */
  computed(document: Sql, key: Sql): Sql;
}

/**
 * What MySQL and MariaDB spell differently. Every other statement this directory writes is the same
 * on both, so each of its modules is a function of one flavour, and an engine of the family is one
 * flavour.
 */
export interface Flavour {
  /** The engine's name, as `SELECT VERSION()` tells it and external mode's catalog reports it. */
  readonly id: "mysql" | "mariadb";
  /** The engine's name as a person reads it, in the module's log. */
  readonly name: "MySQL" | "MariaDB";
  /** The binary, NO PAD collation of every text column, literal and bound parameter. */
  readonly binaryCollation: string;
  /** The column type of a JSON document, in the binary collation. */
  readonly jsonType: Sql;
  /** The most containers a stored JSON document nests. */
  readonly maxJsonNesting: number;
  /** The errno a statement fails with when a JSON document it reads or builds nests too deep. */
  readonly tooDeepErrno: number;
  /**
   * Whether a JSON document a statement reads too deep answers SQL NULL with a
   * {@link Flavour.tooDeepErrno} warning, rather than failing the statement.
   */
  readonly warnsTooDeep: boolean;
  /** The containers the engine's one-row hold nests a value in, as a poll reads each image. */
  readonly heldNesting: number;
  /** Whether a `multi` index over a JSON array can be built as a multi-valued index. */
  readonly multiValuedIndex: boolean;
  /** Whether `DEFAULT(column)` names a default that is an expression, and not only a literal one. */
  readonly namesExpressionDefaults: boolean;
  /** The last instant a `TIMESTAMP` holds, in epoch milliseconds. */
  readonly lastTimestamp: number;
  /** Session assignments of the engine's own that the pin adds to the family's. */
  readonly pinned: readonly Sql[];
  /** The session assignment that stops a read after `ms`, where 0 leaves reads unbounded. */
  readTimeout(ms: number): Sql;
  /** The statement, free of {@link Flavour.readTimeout} where it writes or changes a table. */
  uncapped(statement: Sql): Sql;
  /** The errnos a read stopped by {@link Flavour.readTimeout} answers. */
  readonly readTimeoutErrnos: readonly number[];
  /** The errno and message pattern of a violated `CHECK` constraint, the constraint's name its group. */
  readonly checkViolation: { readonly errno: number; readonly named: RegExp };
  /**
   * Whether two JSON values are equal as JSON, SQL NULL where either is; absent where `=`, `<=>` and
   * the orderings already compare two JSON values as JSON rather than as text.
   */
  readonly jsonEquals?: (left: Sql, right: Sql) => Sql;
  /** {@link JsonSyntax.unchanged} of the engine. */
  readonly jsonUnchanged?: JsonSyntax["unchanged"];
  /**
   * `read` of JSON values, which may spell each many times over. MariaDB reserves memory for each
   * select of a statement by the columns of the selects nested beside it, so copies of a nested query
   * cost the square of their number: there a one-row table holds each value that holds a query.
   */
  heldOnce(values: readonly Sql[], read: (...held: Sql[]) => Sql): Sql;
  /** JSON text as a JSON value, one the JSON functions take whole rather than as a string. */
  json(text: Sql): Sql;
  /** A path through keys, each as the engine's paths spell it. */
  keyPath(keys: readonly string[]): Sql;
  /** {@link KeyColumnSyntax.reread} of the engine. */
  readonly rereadKeys?: KeyColumnSyntax["reread"];
  /** Absent where the engine stores every key decoded, so a path finds a key however it was written. */
  readonly escapedKeys?: EscapedKeys;
  /**
   * Present where the engine stores an object as written, one key named twice included: the key
   * of each of its members in order, as a JSON array, or SQL NULL with a
   * {@link Flavour.tooDeepErrno} warning where the server cannot list them, as MariaDB 11.8 for an
   * object whose `JSON_DEPTH` passes {@link Flavour.maxJsonNesting}.
   */
  readonly memberKeys?: (object: Sql) => Sql;
  /** The JSON syntax's `present`, which depends on how the engine compares a JSON string. */
  present(value: Sql): Sql;
  /** The JSON syntax's `absent`, which depends on how the engine compares a JSON string. */
  absent(value: Sql): Sql;
  /**
   * `JSON_VALUE` of the path, whatever the length of the string it finds: a string's text, SQL
   * NULL for an absent value and a JSON null.
   */
  value(document: Sql, path: Sql): Sql;
  /**
   * Whether {@link Flavour.value} is SQL NULL exactly where a member read is absent or equal to a
   * JSON null, so a default's text is one `COALESCE`. MySQL's documents hold their keys decoded.
   * MariaDB's `JSON_VALUE` finds a plain key stored escaped, as `"f\u0072"`, that the member
   * read leaves unread.
   */
  readonly valueIsRead: boolean;
  /** A double as a JSON number, a negative zero included. */
  number(value: Sql): Sql;
  /**
   * The JSON syntax's `canonicalNumber`, which depends on how the engine stores a number and
   * whether its dedup compares a container as JSON or as text.
   */
  canonicalNumber(value: Sql): Sql;
  /** Whether JSON text the engine parses keeps a finite number exactly. */
  keepsInText(value: number): boolean;
  /** A comparison's truth as a JSON boolean; SQL NULL stays SQL NULL. */
  boolean(truth: Sql): Sql;
  /** Whether a JSON array holds an element, which a JSON value or a scalar can be. */
  includes(array: Sql, element: Sql): Sql;
  /** The JSON syntax's `truthy`, which depends on how the engine compares two JSON values. */
  truthy(value: Sql): Sql;
  /** The JSON syntax's `collect`, which depends on the order the engine's aggregates keep. */
  readonly collect: JsonSyntax["collect"];
  /** The JSON syntax's `collectsDistinct`, which depends on what the engine's aggregates take. */
  readonly collectsDistinct: boolean;
  /** The JSON syntax's `inPlace`, where a derived table reads no outer column. */
  readonly inPlace?: JsonSyntax["inPlace"];
  /**
   * Present where an `UPDATE` that reads another table before the written one writes a computed
   * `DEFAULT` as its type's zero.
   */
  readonly zeroesLateDefaults?: true;
  /** Whether an `INSERT` can answer values of the row it wrote, by a `RETURNING` clause. */
  readonly returning: boolean;
  /** The row syntax's `aggregatesGroupTerms`. */
  readonly aggregatesGroupTerms: boolean;
  /** Whether a derived table can read the columns of the tables joined before it. */
  readonly lateral: boolean;
  /** Whether a subquery inside a table function's argument can read a column of an outer query. */
  readonly outerInTableFunction: boolean;
  /**
   * Present where the engine joins on an equality no index serves by block nested loop, evaluating
   * each operand once per pair of rows, where MySQL hash joins it: the keyed join's JSON hash.
   */
  readonly nestedLoopJoin?: Pick<KeyedJoinSyntax, "jsonHash">;
  /**
   * A one-row table, without its alias, holding values the enclosing row computes. MySQL reads an
   * outer column inside a derived table; MariaDB reads one only inside `JSON_TABLE`.
   */
  hold(columns: readonly Held[]): Sql;
  /** {@link Flavour.hold} of one JSON value without nesting it deeper; no row where it is SQL NULL. */
  holdBare(held: Held): Sql;
  /** A JSON column of `JSON_TABLE` as a JSON value, which the JSON functions take whole. */
  tabled(column: Sql): Sql;
  /** {@link JsonSyntax.laidInstant}, present where {@link Flavour.instant} spells its text many times. */
  readonly laidInstant?: (instant: Sql) => Sql;
  /** ISO 8601 text, validated, read as the UTC instant it names, its `Z` or zone offset included. */
  instant(text: Sql): Sql;
  /** The text the engine casts to `DATETIME(6)` as the UTC instant `date` holds. */
  instantText(date: Date): string;
  /** Whether `text` matches the translated `pattern`, case-sensitively. */
  matches(text: Sql, pattern: Sql): Sql;
  /** How `REGEXP_REPLACE` names the text a pattern's numbered group captured. */
  captured(group: number): string;
  /**
   * `information_schema.COLUMNS`' default and `EXTRA` as MySQL spells them: the default's own text,
   * NULL for none, and `DEFAULT_GENERATED` among the extras of a default that is an expression.
   */
  readonly columnDefault: { readonly value: Sql; readonly extra: Sql };
  /** Whether an index of `information_schema.STATISTICS` is one the optimizer may use, `YES` or `NO`. */
  readonly indexVisible: Sql;
  /**
   * Whether a row of `information_schema.STATISTICS` is a column that tells the rows a table holds
   * now apart, in a statement on the relations `isListed` holds for.
   */
  indexPart(isListed: Sql): Sql;
  /** External mode's catalog member naming a relation's JSON columns, where its columns cannot tell. */
  readonly jsonColumns?: ExternalCatalogSyntax["jsonColumns"];
  /**
   * A catalog column's type as the catalog reads it, from `information_schema.COLUMNS` at `column`,
   * for the columns of the tables `isListed` holds for: a test of the `TABLE_NAME` of a catalog row
   * in the connection's database.
   */
  catalogType(column: Sql, isListed: Sql): CatalogType;
}

/** A type read in SQL: its value, and what is joined to the columns for it to read, which adds no row. */
export interface CatalogType {
  readonly value: Sql;
  readonly join: Sql;
}

/** The digits of the largest row number, to which an ordinal is padded so its text sorts as it does. */
const ORDINAL_DIGITS = 20;

/**
 * Collects JSON values without reading any back from text, since MySQL 8.4's JSON parser reads some
 * doubles of 17 significant digits as a neighbour. `JSON_ARRAYAGG` takes no order, so an ordered
 * array is first an object keyed by each row's ordinal at a fixed width: the server keeps an
 * object's keys sorted, and `$.*` reads its members in that order. It takes no dedup either, so a
 * dedup passes the number of each element's value as the ordinal, and the object keeps one member
 * per number.
 *
 * Both aggregates keep a member per row, a SQL NULL one included, so the rows `kept` leaves out are
 * dropped from what they built: as elements without the member a kept one is held in, or as the one
 * member under an empty key.
 */
function Collect(
  element: Sql,
  ordinal: Sql | undefined,
  distinct: boolean,
  kept?: Sql,
): Sql {
  assert(
    !distinct,
    "MySQL collects a dedup by the number of each element's value, never by its aggregate",
  );
  if (ordinal === undefined) {
    const collected = kept
      ? sql`JSON_EXTRACT(JSON_ARRAYAGG(CASE WHEN ${kept} THEN JSON_OBJECT('v', ${element}) END), '$[*].v')`
      : sql`JSON_ARRAYAGG(${element})`;
    return sql`COALESCE(${collected}, JSON_ARRAY())`;
  }
  const key = sql`LPAD(${ordinal}, ${int(ORDINAL_DIGITS)}, '0')`;
  const members = kept
    ? sql`JSON_REMOVE(JSON_OBJECTAGG(CASE WHEN ${kept} THEN ${key} ELSE '' END, ${element}), '$.""')`
    : sql`JSON_OBJECTAGG(${key}, ${element})`;
  return sql`COALESCE(JSON_EXTRACT(${members}, '$.*'), JSON_ARRAY())`;
}

/** How the row reads back a value {@link Flavour.hold} holds at `alias`. */
export function HeldRead(flavour: Flavour, alias: string, held: Held): Sql {
  const column = sql`${ident(alias)}.${ident(held.name)}`;
  return held.kind === "text" ? column : flavour.tabled(column);
}

/**
 * A JSON value to hold where `JSON_TABLE` reads it. MySQL 8.4 cannot resolve a held column inside
 * `JSON_TABLE` where a derived table around it selects the same outer column bare, so MySQL holds
 * it cast: a merge holds the row as its left side and walks or merges it again inside.
 */
export function Holdable(flavour: Flavour, value: Sql): Sql {
  return flavour.outerInTableFunction ? value : sql`CAST(${value} AS JSON)`;
}

const UTC_DESIGNATOR = /Z$/;
const UTC_OFFSET = "+00:00";

/** Put before a pattern, it changes nothing the match type does not say, and leaves no pattern empty, which the server refuses. */
const CASE_SENSITIVE = sql`'(?-i)'`;

/**
 * The longest `CHAR` a `RETURNING` clause takes. `JSON_VALUE` answers SQL NULL for a string longer
 * than its type, `VARCHAR(512)` by default.
 */
const MAX_TEXT_CHARS = 4294967295;

/** The JavaScript falsy values a JSON value can hold; `NaN` and `undefined` have no spelling. */
const FALSY = sql`CAST('[null, false, 0, ""]' AS JSON)`;

/** 2^63, the first magnitude a `SIGNED` cannot hold, as a double. */
const SIGNED_BOUND = sql`9223372036854775808e0`;

/** 2^63 as an exact decimal, which a decimal just below it compares under, where a double rounds. */
const SIGNED_BOUND_DECIMAL = sql`9223372036854775808`;

/** 2^64, the first magnitude an `UNSIGNED` cannot hold, as a double. */
const UNSIGNED_BOUND = sql`18446744073709551616e0`;

/** 2^64 as an exact decimal. */
const UNSIGNED_BOUND_DECIMAL = sql`18446744073709551616`;

/** 10^35, the first magnitude a `DECIMAL(65, 30)` cannot hold, as a double. */
const DECIMAL_BOUND = sql`1e35`;

/**
 * MySQL parses `1` as an integer and `1.0` as a double, keeps `CAST(1.0 AS JSON)` as a decimal, and
 * spells the three apart, so a double or a decimal that holds an integer below 2^64 becomes that
 * integer, -0 becoming 0, and `1e19` meets `10000000000000000000`, which MySQL parses as unsigned;
 * a double from 2^63 becomes the digits of its shortest decimal, as MySQL compares it with an
 * integer, its own cast to `UNSIGNED` stopping at 2^63. A decimal is read as one, which keeps the digits a double would round. Any other
 * decimal, which keeps the scale it was written with, becomes the double it equals where one holds
 * it exactly, and otherwise its value at the greatest scale, so `1.5` and `1.50` meet; one too large for that scale keeps its text. The type name
 * is compared as bytes: `JSON_TYPE` answers in `utf8mb4_bin`, which a literal in the session's
 * collation cannot be compared with.
 */
function CanonicalNumber(value: Sql): Sql {
  const type = sql`CAST(JSON_TYPE(${value}) AS BINARY)`;
  const integer = (number: Sql, bound: Sql) =>
    sql`${number} = FLOOR(${number}) AND ABS(${number}) < ${bound}`;
  const unsigned = (number: Sql, bound: Sql) =>
    sql`${number} = FLOOR(${number}) AND ${number} >= 0 AND ${number} < ${bound}`;
  const double = sql`JSON_VALUE(${value}, '$' RETURNING DOUBLE)`;
  const decimal = sql`JSON_VALUE(${value}, '$' RETURNING DECIMAL(65, 30))`;
  const scaled = sql`CAST(${decimal} AS DECIMAL(65, 30))`;
  return sql`(CASE WHEN ${type} = 'DOUBLE' AND ${integer(double, SIGNED_BOUND)} THEN CAST(CAST(${double} AS SIGNED) AS JSON) WHEN ${type} = 'DECIMAL' AND ${integer(decimal, SIGNED_BOUND_DECIMAL)} THEN CAST(CAST(${decimal} AS SIGNED) AS JSON) WHEN ${type} = 'DOUBLE' AND ${unsigned(double, UNSIGNED_BOUND)} THEN CAST(CAST(CAST(${double} AS DECIMAL(20, 0)) AS UNSIGNED) AS JSON) WHEN ${type} = 'DECIMAL' AND ${unsigned(decimal, UNSIGNED_BOUND_DECIMAL)} THEN CAST(CAST(${decimal} AS UNSIGNED) AS JSON) WHEN ${type} = 'DECIMAL' AND ABS(${double}) < ${DECIMAL_BOUND} AND CAST(${double} AS DECIMAL(65, 30)) = ${scaled} THEN CAST(${double} AS JSON) WHEN ${type} = 'DECIMAL' AND ${scaled} IS NOT NULL THEN CAST(${scaled} AS JSON) ELSE ${value} END)`;
}

/**
 * MySQL 8.4 LTS and 9.7 LTS. MySQL 8.4's JSON parser reads some doubles of 17 significant digits as
 * a neighbour, and JSON text spells a negative zero `0`, so of the finite numbers only a safe
 * integer other than -0 survives the text; any other goes as a bound `DOUBLE`.
 */
export const MYSQL: Flavour = {
  id: "mysql",
  name: "MySQL",
  binaryCollation: "utf8mb4_0900_bin",
  jsonType: sql`JSON`,
  maxJsonNesting: 100,
  tooDeepErrno: 3157,
  warnsTooDeep: false,
  heldNesting: 0,
  multiValuedIndex: true,
  namesExpressionDefaults: false,
  lastTimestamp: Date.UTC(2038, 0, 19, 3, 14, 7, 999),
  pinned: [sql`autocommit = 1`],
  readTimeout: (ms) => sql`max_execution_time = ${int(ms)}`,
  uncapped: (statement) => statement,
  readTimeoutErrnos: [3024],
  checkViolation: {
    errno: 3819,
    named: /^Check constraint '(.*)' is violated/s,
  },
  heldOnce: (values, read) => read(...values),
  json: (text) => sql`CAST(${text} AS JSON)`,
  keyPath: (keys) =>
    lit(`$${keys.map((key) => `.${JSON.stringify(key)}`).join("")}`),
  present: (value) => sql`NULLIF(${value}, CAST('null' AS JSON))`,
  absent: (value) =>
    sql`((${value} IS NULL) OR (${value} = CAST('null' AS JSON)))`,
  value: (document, path) =>
    sql`JSON_VALUE(${document}, ${path} RETURNING CHAR(${int(MAX_TEXT_CHARS)}))`,
  valueIsRead: true,
  number: (value) => sql`CAST(${value} AS JSON)`,
  canonicalNumber: CanonicalNumber,
  keepsInText: (value) => Number.isSafeInteger(value) && !Object.is(value, -0),
  boolean: (truth) => sql`CAST(${truth} AS JSON)`,
  includes: (array, element) => sql`(${element} MEMBER OF (${array}))`,
  truthy: (value) => sql`(NOT (${value} MEMBER OF (${FALSY})))`,
  collect: Collect,
  collectsDistinct: false,
  zeroesLateDefaults: true,
  returning: false,
  aggregatesGroupTerms: true,
  lateral: true,
  outerInTableFunction: false,
  hold: (columns) =>
    sql`(SELECT ${join(
      columns.map((held) => sql`${held.value} AS ${ident(held.name)}`),
      sql`, `,
    )})`,
  holdBare: (held) => sql`(SELECT ${held.value} AS ${ident(held.name)})`,
  tabled: (column) => column,
  instant: (text) =>
    sql`CAST(REPLACE(${text}, 'Z', ${lit(UTC_OFFSET)}) AS DATETIME(6))`,
  instantText: (date) => date.toISOString().replace(UTC_DESIGNATOR, UTC_OFFSET),
  matches: (text, pattern) =>
    sql`REGEXP_LIKE(${text}, CONCAT(${CASE_SENSITIVE}, ${pattern}), 'c')`,
  captured: (group) => `$${group}`,
  columnDefault: { value: sql`COLUMN_DEFAULT`, extra: sql`EXTRA` },
  indexVisible: sql`IS_VISIBLE`,
  indexPart: () => sql`TRUE`,
  catalogType: (column) => ({
    value: sql`${column}.${ident("COLUMN_TYPE")}`,
    join: sql``,
  }),
};
