import type {
  DocumentMember,
  JsonKind,
  JsonSyntax,
  ScalarKind,
  Walk,
  WalkKind,
} from "../sql-types";
import type { Ordering } from "../../implementations/database/json";
import {
  type Sql,
  ident,
  int,
  join,
  lit,
  param,
  sql,
  OperandOf,
} from "../../statement";
import { PlainWalkReads } from "../plain-walk";
import { ParsesAsInstant } from "./sql-time";

const COMMA = sql`, `;
const EMPTY_OBJECT = sql`'{}'::jsonb`;
const EMPTY_ARRAY = sql`'[]'::jsonb`;
const JSON_NULL = sql`'null'::jsonb`;

/** PostgreSQL refuses a call of more arguments than this. */
const MAX_ARGUMENTS = 100;

/** The JavaScript falsy values a JSON value can hold; `NaN` and `undefined` have no spelling. */
const FALSY = sql`array['null', 'false', '0', '""']::jsonb[]`;

/** The bounds of an `integer`, the type of a subscript; one past them fails the statement. */
const INT4_MIN = int(-2147483648);
const INT4_MAX = int(2147483647);

function Member(document: Sql, ...keys: readonly string[]): Sql {
  return keys.reduce((value, key) => sql`(${value} -> ${lit(key)})`, document);
}

function Is(value: Sql, kinds: readonly JsonKind[]): Sql {
  const [first, ...rest] = kinds.map(lit);
  return rest.length === 0
    ? sql`jsonb_typeof(${value}) = ${first}`
    : sql`jsonb_typeof(${value}) IN (${join([first, ...rest], COMMA)})`;
}

function Unquoted(value: Sql): Sql {
  return sql`(${value} #>> '{}')`;
}

/**
 * The numbers a double holds. A JSON number has any magnitude, and the cast of one past the largest
 * double, or nearer to zero than the smallest, fails the statement.
 */
const DOUBLES = sql`'strict $ ? (@ == 0 || (@ > 2.5e-324 && @ <= 1.7976931348623157e308) || (@ < -2.5e-324 && @ >= -1.7976931348623157e308))'`;

/**
 * A value read out of JSON as a scalar. An index over an undeclared field keys on this expression,
 * and PostgreSQL serves a query from it only where the query spells the same one.
 */
const READS: Record<ScalarKind, (value: Sql) => Sql> = {
  text: (value) =>
    sql`(CASE WHEN ${Is(value, ["string"])} THEN ${Unquoted(value)} END)`,
  float: (value) =>
    sql`(jsonb_path_query_first(${value}, ${DOUBLES})::double precision)`,
  bool: (value) =>
    sql`(CASE WHEN ${Is(value, ["boolean"])} THEN (${Unquoted(value)}::boolean) END)`,
  timestamp: (value) =>
    sql`(CASE WHEN ${Is(value, ["string"])} AND ${ParsesAsInstant(Unquoted(value))} THEN (${Unquoted(value)}::timestamptz) END)`,
};

const ORDERINGS: Record<Ordering, Sql> = {
  "=": sql`=`,
  "<": sql`<`,
  "<=": sql`<=`,
  ">": sql`>`,
  ">=": sql`>=`,
};

/**
 * A `jsonb` builder over `items`, `perCall` of them to a call. Several calls are joined with `||`,
 * which concatenates lists and merges objects into what one call would answer.
 */
function Built(builder: Sql, items: readonly Sql[], perCall: number): Sql {
  const Call = (from: number) =>
    sql`${builder}(${join(items.slice(from, from + perCall), COMMA)})`;
  if (items.length <= perCall) return Call(0);
  const calls = Array.from(
    { length: Math.ceil(items.length / perCall) },
    (_, index) => Call(index * perCall),
  );
  return sql`(${join(calls, sql` || `)})`;
}

/** `jsonb_build_object` converts a member as `to_jsonb` does, so it takes the value and converts it once. */
function BuiltObject(entries: readonly (readonly [string, Sql])[]): Sql {
  const members = entries.map(
    ([name, value]) =>
      sql`${lit(name)}, ${OperandOf(value, "to_jsonb(") ?? value}`,
  );
  return Built(sql`jsonb_build_object`, members, MAX_ARGUMENTS / 2);
}

function ContainerMember({ name, value }: DocumentMember): Sql {
  return sql`(CASE WHEN ${value} IS NULL THEN ${EMPTY_OBJECT} ELSE ${BuiltObject([[name, value]])} END)`;
}

/**
 * The members come after the overflow, since `||` keeps the last value of a key. A scalar member that
 * is SQL NULL is stripped. A JSON-backed one is added on its own, since `jsonb_strip_nulls` recurses
 * and would delete the nulls stored inside it.
 */
function Document(members: readonly DocumentMember[], overflow?: Sql): Sql {
  const scalars = members.filter((member) => !member.container);
  const parts = [
    ...(overflow ? [overflow] : []),
    sql`jsonb_strip_nulls(${BuiltObject(scalars.map(({ name, value }) => [name, value]))})`,
    ...members.filter((member) => member.container).map(ContainerMember),
  ];
  return sql`(${join(parts, sql` || `)})`;
}

function TextArray(texts: readonly string[]): Sql {
  return sql`array[${join(texts.map(lit), COMMA)}]::text[]`;
}

function RemoveKeys(document: Sql, keys: readonly string[]): Sql {
  return keys.length === 0 ? document : sql`(${document} - ${TextArray(keys)})`;
}

/** `OFFSET 0` keeps the planner from writing the value out in both places that read it. */
function Without(value: Sql, keys: readonly string[], alias: string): Sql {
  const kept = sql`${ident(alias)}.${ident("kept")}`;
  return sql`(SELECT ${RemoveKeys(kept, keys)} FROM (SELECT ${value} AS ${ident("kept")} OFFSET 0) AS ${ident(alias)} WHERE ${Is(kept, ["object", "array"])})`;
}

/** `?&` finds a list's elements too, so the document is tested for an object first; a GIN index serves both. */
function HasKey(document: Sql, key: string): Sql {
  return sql`(${document} @> ${EMPTY_OBJECT} AND ${document} ?& ${TextArray([key])})`;
}

/**
 * `jsonb_agg` keeps the order of its input without promising it, so the order is named, and it
 * answers SQL NULL over no row.
 */
function Collect(
  element: Sql,
  ordinal: Sql | undefined,
  distinct: boolean,
  kept?: Sql,
): Sql {
  const deduped = distinct ? sql`DISTINCT ${element}` : element;
  const ordered = ordinal ? sql` ORDER BY ${ordinal}` : sql``;
  const filtered = kept ? sql` FILTER (WHERE ${kept})` : sql``;
  return sql`COALESCE(jsonb_agg(${deduped}${ordered})${filtered}, ${EMPTY_ARRAY})`;
}

const ORDINAL = "ord";
const VALUE = "value";
const COLUMNS = sql`${ident(VALUE)}, ${ident(ORDINAL)}`;
const MEMBER_COLUMNS = sql`${ident("key")}, ${COLUMNS}`;

/**
 * An object's keys and its member values both come in the order `jsonb` stores them in, so a walk
 * of each lines up element for element.
 */
const WALKS: Record<
  WalkKind,
  { readonly rows: (source: Sql) => Sql; readonly columns: Sql }
> = {
  elements: {
    rows: (source) => sql`jsonb_array_elements(${source})`,
    columns: COLUMNS,
  },
  keys: {
    rows: (source) => sql`jsonb_object_keys(${source})`,
    columns: COLUMNS,
  },
  members: {
    rows: (source) => sql`jsonb_each(${source})`,
    columns: MEMBER_COLUMNS,
  },
};

function WalkRows(kind: WalkKind, source: Sql, alias: string): Walk {
  const { rows, columns } = WALKS[kind];
  const relation = ident(alias);
  const from = sql`${rows(source)} WITH ORDINALITY AS ${relation}(${columns})`;
  const value = sql`${relation}.${ident(VALUE)}`;
  return {
    from: sql`(SELECT * FROM ${from})`,
    ordinal: sql`${relation}.${ident(ORDINAL)}`,
    value: kind === "keys" ? sql`to_jsonb(${value})` : value,
    ...PlainWalkReads(from),
  };
}

/**
 * The guard is on the result, since `||` wraps a side that is not an object into an array. The
 * merge is held in a derived table so each side is spelled once however many merges are chained.
 */
function ShallowMerge(left: Sql, right: Sql, alias: string): Sql {
  const merged = sql`${ident(alias)}.${ident("merged")}`;
  return sql`(SELECT ${merged} FROM (SELECT ${left} || ${right} AS ${ident("merged")}) AS ${ident(alias)} WHERE ${Is(merged, ["object"])})`;
}

function Split(text: Sql, separator: string, limit: number | undefined): Sql {
  const pieces = sql`string_to_array(${text}, ${param(separator)}::text)`;
  return limit === undefined
    ? sql`(to_jsonb(${pieces}))`
    : sql`(to_jsonb((${pieces})[1:${int(limit)}]))`;
}

/**
 * Whether a list holds an element that equals a value, rather than one that contains it; SQL NULL for
 * no list. In a select list the elements are read as they come, where a `FROM` stores them first.
 */
function HoldsEqual(array: Sql, element: Sql): Sql {
  const held = sql`${ident("held")}.${ident(VALUE)}`;
  return sql`(SELECT bool_or(${held} = ${element}) FROM (SELECT jsonb_array_elements(CASE WHEN ${Is(array, ["array"])} THEN ${array} END) AS ${ident(VALUE)}) AS ${ident("held")})`;
}

/** Whether a value is found by `@>` as itself: no object and no list, SQL NULL included. */
function IsWhole(value: Sql): Sql {
  return sql`((${Is(value, ["array", "object"])}) IS NOT TRUE)`;
}

/** `@>`, which a GIN index serves, finds the objects and the lists that contain the element too. */
function Includes(array: Sql, element: Sql, kind?: ScalarKind): Sql {
  const contains = sql`(${array} @> jsonb_build_array(${element}))`;
  return kind
    ? contains
    : sql`(${contains} AND (${IsWhole(element)} OR ${HoldsEqual(array, element)}))`;
}

/** The JSON operators, over `jsonb`, whose own equality and ordering compare values as JSON. */
export const JSON_SYNTAX: JsonSyntax = {
  member: Member,
  dynamicMember: (document, key) => sql`(${document} -> ${key})`,
  is: Is,
  as: (value, kind) => READS[kind](value),
  compare: (left, right, operator) =>
    sql`${left} ${ORDERINGS[operator]} ${right}`,
  order: (value) => [value],
  same: (left, right) => sql`(${left} IS NOT DISTINCT FROM ${right})`,
  canonicalNumber: (value) => value,
  of: (value) => sql`to_jsonb(${value})`,
  parse: (text) => sql`(${text})::jsonb`,
  text: (value) => sql`(${value})::text`,
  null: JSON_NULL,
  present: (value) => sql`NULLIF(${value}, ${JSON_NULL})`,
  absent: (value) => sql`((${value} IS NULL) OR (${value} = ${JSON_NULL}))`,
  emptyObject: EMPTY_OBJECT,
  emptyArray: EMPTY_ARRAY,
  object: BuiltObject,
  objectText: (entries) => sql`(${BuiltObject(entries)})::text`,
  array: (items) => Built(sql`jsonb_build_array`, items, MAX_ARGUMENTS),
  document: Document,
  removeKeys: RemoveKeys,
  without: Without,
  setKeys: (document, entries) =>
    entries.length === 0
      ? document
      : sql`(${document} || ${BuiltObject(entries)})`,
  hasKey: HasKey,
  includes: Includes,
  keyHolds: (key, value) =>
    sql`(${key} @> ${value} AND (${IsWhole(value)} OR ${key} = ${value} OR ${HoldsEqual(key, value)}))`,
  indexedElements: (column) => column,
  truthy: (value) => sql`(${value} <> ALL (${FALSY}))`,
  collect: Collect,
  collectsDistinct: true,
  length: (array) => sql`jsonb_array_length(${array})`,
  at: (array, position) =>
    sql`(${array} -> (LEAST(GREATEST(trunc(${position}), ${INT4_MIN}), ${INT4_MAX})::int))`,
  concatArrays: (left, right) => sql`(${left} || ${right})`,
  shallowMerge: ShallowMerge,
  split: Split,
  walk: WalkRows,
};
