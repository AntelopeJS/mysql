import type {
  ConstantJson,
  DocumentMember,
  JsonKind,
  JsonSyntax,
  ScalarKind,
  Walk,
  WalkKind,
} from "../sql-types";
import type { Ordering } from "../../implementations/database/json";
import {
  IsBoolean,
  IsNumber,
  IsString,
} from "../../implementations/database/guards";
import { type Sql, ident, int, join, lit, param, sql } from "../../statement";
import { PlainWalkReads } from "../plain-walk";
import { IsoText } from "./sql-time";

const COMMA = sql`, `;
const CONCAT = sql` || `;
const EMPTY_OBJECT = sql`'{}'`;
const EMPTY_ARRAY = sql`'[]'`;
const JSON_NULL = sql`'null'`;

/** The deepest an expression may nest is 1,000, and a chain of `||` nests one level a part. */
const PARTS_A_GROUP = 200;

/** The names `json_type` gives each kind. */
const TYPE_NAMES: Record<JsonKind, readonly string[]> = {
  object: ["object"],
  array: ["array"],
  string: ["text"],
  number: ["integer", "real"],
  boolean: ["true", "false"],
  null: ["null"],
};

/**
 * What a JSON value that is no string and no number sorts and compares by. SQLite puts every number
 * before every text and every text before every blob, and no JSON number is an infinity.
 */
const KEYS_BY_TYPE = {
  null: sql`-9e999`,
  false: sql`x'00'`,
  true: sql`x'01'`,
  array: sql`x'02'`,
  object: sql`x'03'`,
} as const;

/** The document a member was read from, and the path to it. */
interface MemberRead {
  readonly document: Sql;
  readonly path: string;
}

const ROOT = "$";

/** What SQLite reads of a JSON value: its kind, as `json_type` names it, and the value itself as SQL. */
interface ValueRead {
  readonly type: Sql;
  readonly value: Sql;
}

/** What {@link Member} built each of its fragments from, so a typed read takes the document and the path in one step. */
const members = new WeakMap<Sql, MemberRead>();

/** What `json_each` already read of an element or a member it answers, which spares parsing its text again. */
const walked = new WeakMap<Sql, ValueRead>();

/** What a JSON value known to be a scalar compares by, where the statement already holds it. */
const scalars = new WeakMap<Sql, Sql>();

function PathTo(key: string): string {
  return `.${JSON.stringify(key)}`;
}

function ReadOf(value: Sql): MemberRead {
  return members.get(value) ?? { document: value, path: ROOT };
}

function Member(document: Sql, ...keys: readonly string[]): Sql {
  if (keys.length === 0) {
    return document;
  }
  const above = ReadOf(document);
  const read = {
    document: above.document,
    path: above.path + keys.map(PathTo).join(""),
  };
  const value = sql`(${read.document} -> ${lit(read.path)})`;
  members.set(value, read);
  return value;
}

function TypeOf(value: Sql): Sql {
  const known = walked.get(value);
  if (known) {
    return known.type;
  }
  const { document, path } = ReadOf(value);
  return path === ROOT
    ? sql`json_type(${document})`
    : sql`json_type(${document}, ${lit(path)})`;
}

/** A value as SQLite reads it: a string's own text, a number, and the text of a list or an object. */
function Extracted(value: Sql): Sql {
  const known = walked.get(value);
  if (known) {
    return known.value;
  }
  const { document, path } = ReadOf(value);
  return sql`json_extract(${document}, ${lit(path)})`;
}

function Is(value: Sql, kinds: readonly JsonKind[]): Sql {
  const names = kinds.flatMap((kind) => TYPE_NAMES[kind]).map(lit);
  return names.length === 1
    ? sql`${TypeOf(value)} = ${names[0]}`
    : sql`${TypeOf(value)} IN (${join(names, COMMA)})`;
}

/**
 * A value read out of JSON as a scalar. An index over a path of a declared field keys on this
 * expression, and SQLite serves a query from it only where the query spells the same one. The cast
 * is the outermost call, so the read has the affinity of a column of its kind: compared with one, an
 * expression of no affinity is converted first, which no index over it serves.
 */
const READS: Record<ScalarKind, (value: Sql) => Sql> = {
  text: (value) =>
    sql`CAST(CASE WHEN ${Is(value, ["string"])} THEN ${Extracted(value)} END AS TEXT)`,
  float: (value) =>
    sql`CAST(CASE WHEN ${Is(value, ["number"])} THEN ${Extracted(value)} END AS REAL)`,
  bool: (value) =>
    sql`CAST(CASE ${TypeOf(value)} WHEN 'true' THEN 1 WHEN 'false' THEN 0 END AS INTEGER)`,
  timestamp: (value) =>
    sql`(CASE WHEN ${Is(value, ["string"])} THEN ajs_instant(${Extracted(value)}) END)`,
};

/**
 * What a JSON value sorts and compares by: a number and a string as themselves, anything else as
 * {@link KEYS_BY_TYPE}, which tells no two lists apart and no two objects. An index may key on it,
 * since it calls no registered function.
 */
export function SortKey(value: Sql): Sql {
  const known = scalars.get(value);
  if (known) {
    return known;
  }
  const cases = Object.entries(KEYS_BY_TYPE).map(
    ([type, key]) => sql`WHEN ${lit(type)} THEN ${key}`,
  );
  return sql`(CASE ${TypeOf(value)} ${join(cases, sql` `)} ELSE ${Extracted(value)} END)`;
}

/** The text equal lists or equal objects share, and an empty one for any other value. */
function ContainerText(value: Sql): Sql {
  return scalars.has(value)
    ? sql`''`
    : sql`(CASE WHEN ${Is(value, ["array", "object"])} THEN ajs_canonical(${Extracted(value)}) ELSE '' END)`;
}

/**
 * The text of a list or an object as it is stored, and an empty one for any other value: what tells
 * two containers apart in an index, which may call no registered function.
 */
export function StoredContainer(value: Sql): Sql {
  return sql`(CASE WHEN ${Is(value, ["array", "object"])} THEN ${Extracted(value)} ELSE '' END)`;
}

type Test = (left: Sql, right: Sql) => Sql;

const TESTS: Record<Ordering, Test> = {
  "=": (left, right) => sql`${left} = ${right}`,
  "<": (left, right) => sql`${left} < ${right}`,
  "<=": (left, right) => sql`${left} <= ${right}`,
  ">": (left, right) => sql`${left} > ${right}`,
  ">=": (left, right) => sql`${left} >= ${right}`,
};

/** The test of the keys an index serves, which holds wherever the whole comparison may. */
const BOUNDS: Record<Ordering, Ordering> = {
  "=": "=",
  "<": "<=",
  "<=": "<=",
  ">": ">=",
  ">=": ">=",
};

/** What tells two values of different keys apart, for each test that is not of equality. */
const STRICT: Partial<Record<Ordering, Ordering>> = {
  "<": "<",
  "<=": "<",
  ">": ">",
  ">=": ">",
};

/** Two values compared by their keys, and two lists or two objects by their canonical texts then. */
function Compare(left: Sql, right: Sql, operator: Ordering): Sql {
  const keys: [Sql, Sql] = [SortKey(left), SortKey(right)];
  if (scalars.has(left) || scalars.has(right)) {
    return sql`(${TESTS[operator](...keys)})`;
  }
  const texts = TESTS[operator](ContainerText(left), ContainerText(right));
  const strict = STRICT[operator];
  const rest = strict ? sql`(${TESTS[strict](...keys)} OR ${texts})` : texts;
  return sql`(${TESTS[BOUNDS[operator]](...keys)} AND ${rest})`;
}

function Same(left: Sql, right: Sql): Sql {
  const keys = sql`${SortKey(left)} IS ${SortKey(right)}`;
  return scalars.has(left) || scalars.has(right)
    ? sql`(${keys})`
    : sql`(${keys} AND ${ContainerText(left)} IS ${ContainerText(right)})`;
}

/** Texts one after the other, in groups, so no expression nests as deep as there are texts. */
function Concatenated(parts: readonly Sql[]): Sql {
  if (parts.length <= PARTS_A_GROUP) {
    return sql`(${join(parts, CONCAT)})`;
  }
  const groups: Sql[] = [];
  for (let from = 0; from < parts.length; from += PARTS_A_GROUP) {
    groups.push(Concatenated(parts.slice(from, from + PARTS_A_GROUP)));
  }
  return Concatenated(groups);
}

/** A value inside a list or an object, where a value that is not there is a null. */
function Item(value: Sql): Sql {
  return sql`COALESCE(${value}, ${JSON_NULL})`;
}

function BuiltObject(entries: readonly (readonly [string, Sql])[]): Sql {
  if (entries.length === 0) {
    return EMPTY_OBJECT;
  }
  const items = entries.flatMap(([name, value], position) => [
    lit(`${position === 0 ? "{" : ","}${JSON.stringify(name)}:`),
    Item(value),
  ]);
  return Concatenated([...items, sql`'}'`]);
}

function BuiltArray(items: readonly Sql[]): Sql {
  return items.length === 0
    ? EMPTY_ARRAY
    : Concatenated([
        ...items.flatMap((item, position) => [
          position === 0 ? sql`'['` : sql`','`,
          Item(item),
        ]),
        sql`']'`,
      ]);
}

/** A member with the comma before it, or nothing where it is SQL NULL. */
function OptionalMember({ name, value }: DocumentMember): Sql {
  return sql`COALESCE(${lit(`,${JSON.stringify(name)}:`)} || ${value}, '')`;
}

/** The members of an object as they stand between its braces, with a comma before them. */
function Inside(object: Sql): Sql {
  return sql`(CASE WHEN ${object} = ${EMPTY_OBJECT} THEN '' ELSE ',' || substr(${object}, 2, length(${object}) - 2) END)`;
}

/** What {@link Inside} answers of a stored object without the keys. The `LIMIT` has the rest computed once. */
function OverflowMembers(overflow: Sql, keys: readonly string[]): Sql {
  const rest = sql`rest.${VALUE}`;
  return sql`(CASE WHEN ${overflow} = ${EMPTY_OBJECT} THEN '' ELSE (SELECT ${Inside(rest)} FROM (SELECT ${RemoveKeys(overflow, keys)} AS ${VALUE} LIMIT 1) AS rest) END)`;
}

/** Written as text: `json_object` has no way to leave out a member, and checks each value it is given. */
function Document(parts: readonly DocumentMember[], overflow?: Sql): Sql {
  const texts = parts.map(OptionalMember);
  if (overflow) {
    const names = parts.map(({ name }) => name);
    texts.push(OverflowMembers(overflow, names));
  }
  return texts.length === 0
    ? EMPTY_OBJECT
    : sql`('{' || substr(${Concatenated(texts)}, 2) || '}')`;
}

function Paths(keys: readonly string[]): Sql {
  return join(
    keys.map((key) => lit(ROOT + PathTo(key))),
    COMMA,
  );
}

function SetKeys(
  document: Sql,
  entries: readonly (readonly [string, Sql])[],
): Sql {
  if (entries.length === 0) {
    return document;
  }
  const set = entries.map(
    ([key, value]) => sql`${lit(ROOT + PathTo(key))}, json(${Item(value)})`,
  );
  return sql`json_set(${document}, ${join(set, COMMA)})`;
}

/** A null with a space before it: the same JSON value, and another text than {@link JSON_NULL}'s. */
const ABSENT_ITEM = sql`' null'`;

/**
 * `group_concat` skips SQL NULL and answers it over no row; a list holds the first and is empty for
 * the second. A dedup compares texts, and keeps an absent value apart from a JSON null.
 */
function Collect(
  element: Sql,
  ordinal: Sql | undefined,
  distinct: boolean,
  kept?: Sql,
): Sql {
  const item = distinct
    ? sql`COALESCE(${element}, ${ABSENT_ITEM})`
    : Item(element);
  const filtered = kept ? sql` FILTER (WHERE ${kept})` : sql``;
  const listed = distinct
    ? sql`group_concat(DISTINCT ${item})${filtered}`
    : sql`group_concat(${item}, ','${ordinal ? sql` ORDER BY ${ordinal}` : sql``})${filtered}`;
  return sql`COALESCE('[' || ${listed} || ']', ${EMPTY_ARRAY})`;
}

const KEY = ident("key");
const TYPE = ident("type");
const VALUE = ident("value");
const ORDINAL = ident("ord");

/** An element or a member as JSON, off the row `json_each` gives it; a JSON null reads as SQL NULL. */
function WalkedValue(relation: Sql): Sql {
  const type = sql`${relation}.${TYPE}`;
  const value = sql`${relation}.${VALUE}`;
  const written = sql`(CASE ${type} WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' WHEN 'null' THEN NULL WHEN 'array' THEN ${value} WHEN 'object' THEN ${value} ELSE json_quote(${value}) END)`;
  walked.set(written, { type: sql`NULLIF(${type}, 'null')`, value });
  return written;
}

/** `json_each` numbers a list's elements from 0, and gives an object's members in order under their names. */
function WalkRows(kind: WalkKind, source: Sql, alias: string): Walk {
  const relation = ident(alias);
  const each = sql`json_each(${source})`;
  const isList = kind === "elements";
  const from = isList
    ? each
    : sql`(SELECT ${KEY}, ${TYPE}, ${VALUE}, row_number() OVER () AS ${ORDINAL} FROM ${each})`;
  return {
    from,
    ordinal: isList
      ? sql`(${relation}.${KEY} + 1)`
      : sql`${relation}.${ORDINAL}`,
    value:
      kind === "keys"
        ? sql`json_quote(${relation}.${KEY})`
        : WalkedValue(relation),
    ...PlainWalkReads(sql`${from} AS ${relation}`),
  };
}

/**
 * Whether a list holds a value, found by reading each element. `json_each` gives a value that is no
 * container a row of its own, so it is asked of a list only.
 */
function Includes(array: Sql, element: Sql, kind?: ScalarKind): Sql {
  const walk = WalkRows("elements", array, "held");
  const known = walked.get(walk.value);
  const held = Item(walk.value);
  if (known) {
    walked.set(held, {
      type: sql`COALESCE(${known.type}, 'null')`,
      value: known.value,
    });
  }
  const sought = kind ? Of(element, kind) : element;
  const found = walk.select(sql`1`, Compare(held, sought, "="));
  return sql`(CASE WHEN ${Is(array, ["array"])} THEN EXISTS ${found} WHEN ${array} IS NOT NULL THEN 0 END)`;
}

/** A value of `kind` as JSON text; SQL NULL stays SQL NULL, and a string "null" is quoted. */
const WRITTEN: Record<ScalarKind, (value: Sql) => Sql> = {
  text: (value) => sql`NULLIF(json_quote(${value}), ${JSON_NULL})`,
  float: (value) => sql`NULLIF(json_quote(${value}), ${JSON_NULL})`,
  bool: (value) =>
    sql`(CASE ${value} WHEN 1 THEN 'true' WHEN 0 THEN 'false' END)`,
  timestamp: (value) => sql`('"' || ${IsoText(value)} || '"')`,
};

/**
 * What a scalar compares by once it is a JSON value. A unary plus takes a column's affinity off it,
 * which would convert the other side and find the text "5" equal to the number 5.
 */
const SCALAR_KEYS: Record<ScalarKind, (value: Sql) => Sql> = {
  text: (value) => sql`+${value}`,
  float: (value) => sql`+${value}`,
  bool: (value) =>
    sql`(CASE ${value} WHEN 1 THEN ${KEYS_BY_TYPE.true} WHEN 0 THEN ${KEYS_BY_TYPE.false} END)`,
  timestamp: IsoText,
};

function Of(value: Sql, kind: ScalarKind): Sql {
  const written = WRITTEN[kind](value);
  scalars.set(written, SCALAR_KEYS[kind](value));
  return written;
}

/** What a constant compares by, where it is no list and no object. */
function ConstantKey(value: ConstantJson): Sql | undefined {
  if (IsString(value) || IsNumber(value)) {
    return param(value);
  }
  if (IsBoolean(value)) {
    return KEYS_BY_TYPE[value ? "true" : "false"];
  }
  return value === null ? KEYS_BY_TYPE.null : undefined;
}

/** A JSON constant, bound whole as its text. */
export function JsonConstant(value: ConstantJson): Sql {
  const bound = param(JSON.stringify(value));
  const key = ConstantKey(value);
  if (key) {
    scalars.set(bound, key);
  }
  return bound;
}

/** A number spelled as JavaScript does, and a list or an object as {@link ContainerText} spells it. */
function Canonical(value: Sql): Sql {
  return sql`(CASE WHEN ${Is(value, ["number", "array", "object"])} THEN ajs_canonical(${value}) ELSE ${value} END)`;
}

function RemoveKeys(document: Sql, keys: readonly string[]): Sql {
  return keys.length === 0
    ? document
    : sql`json_remove(${document}, ${Paths(keys)})`;
}

/** A subquery with a `LIMIT` is not flattened, so its one value is computed once. */
function Without(value: Sql, keys: readonly string[], alias: string): Sql {
  const kept = sql`${ident(alias)}.${ident("kept")}`;
  return sql`(SELECT ${RemoveKeys(kept, keys)} FROM (SELECT ${value} AS ${ident("kept")} LIMIT 1) AS ${ident(alias)} WHERE ${Is(kept, ["object"])})`;
}

/**
 * JSON as minified text, which every function of SQLite takes and no column type changes. Two texts
 * of one value may differ in the order of their keys and the spelling of their numbers, so values
 * compare by {@link SortKey} and {@link ContainerText}, never by their text.
 */
export const JSON_SYNTAX: JsonSyntax = {
  member: Member,
  texts: {
    member: (document, ...keys) =>
      sql`(${document} ->> ${lit(ROOT + keys.map(PathTo).join(""))})`,
    orDefault: (value, def) => [
      sql`COALESCE(${join([...value, ...def], COMMA)})`,
    ],
  },
  dynamicMember: (document, key) =>
    sql`(${document} -> ('$.' || json_quote(${key})))`,
  is: Is,
  as: (value, kind) => READS[kind](value),
  compare: Compare,
  order: (value) => [SortKey(value)],
  same: Same,
  canonicalNumber: Canonical,
  of: Of,
  parse: (text) => sql`json(${text})`,
  text: Canonical,
  null: JSON_NULL,
  present: (value) => sql`NULLIF(${value}, ${JSON_NULL})`,
  absent: (value) => sql`(${Item(value)} = ${JSON_NULL})`,
  emptyObject: EMPTY_OBJECT,
  emptyArray: EMPTY_ARRAY,
  object: BuiltObject,
  objectText: BuiltObject,
  array: BuiltArray,
  document: Document,
  removeKeys: RemoveKeys,
  without: Without,
  setKeys: SetKeys,
  hasKey: (document, key) =>
    sql`(json_type(${document}, ${lit(ROOT + PathTo(key))}) IS NOT NULL)`,
  includes: Includes,
  keyHolds: (key, value) =>
    sql`(${Compare(key, value, "=")} OR COALESCE(${Includes(key, value)}, 0))`,
  indexedElements: (column) => column,
  truthy: (value) =>
    sql`(${value} <> ${JSON_NULL} AND (${value} ->> ${lit(ROOT)}) NOT IN (0, ''))`,
  collect: Collect,
  collectsDistinct: true,
  length: (array) => sql`json_array_length(${array})`,
  at: (array, position) => sql`(${array} -> CAST(${position} AS INTEGER))`,
  concatArrays: (left, right) => sql`ajs_concat(${left}, ${right})`,
  shallowMerge: (left, right) => sql`ajs_merge(${left}, ${right})`,
  split: (text, separator, limit) =>
    sql`ajs_split(${text}, ${param(separator)}, ${int(limit ?? -1)})`,
  walk: WalkRows,
};
