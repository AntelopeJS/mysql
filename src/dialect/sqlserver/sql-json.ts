import type {
  DocumentMember,
  JsonSyntax,
  ScalarKind,
  Walk,
  WalkKind,
} from "../sql-types";
import { IsString } from "../../implementations/database/guards";
import type { Ordering } from "../../implementations/database/json";
import { OPAQUE } from "../../implementations/database/types";
import { type Sql, ident, int, join, lit, param, sql } from "../../statement";
import { ConstantOf, TextConstant } from "./constants";
import { IsNull } from "./rows-source";
import { HeldRow, WithHeld } from "./held-row";
import { KEY_COLUMNS } from "./sql-key-columns";
import { MayBeEscaped } from "./spelled-keys";
import {
  As,
  CanonicalNumber,
  DynamicMember,
  Guarded,
  Is,
  JSON_NULL,
  JsonConstant,
  JsonText,
  Keyed,
  Member,
  Opened,
  PathTo,
  Present,
  Quoted,
  SortKey,
  Walked,
} from "./sql-json-read";
import { JSON_TEXTS } from "./sql-json-texts";
import { NumberText } from "./sql-numbers";
import { IsoText } from "./sql-time";
import { BINARY, Concatenated, TEXT_END, WholeText } from "./text";

const COMMA = sql`, `;
const EMPTY_OBJECT = TextConstant(sql`N'{}'`, "{}");
const EMPTY_ARRAY = TextConstant(sql`N'[]'`, "[]");

/**
 * Two high surrogates in a row, which no well-formed text holds, stand for a separator while the text
 * is escaped. One would not do: a comparison by UTF-16 units finds it inside a character.
 */
const CUT = sql`NCHAR(55296) + NCHAR(55296)`;

const KEY = ident("key");
const TYPE = ident("type");
const VALUE = ident("value");
const ORDINAL = ident("ord");

const OPERATORS: Record<Ordering, Sql> = {
  "=": sql`=`,
  "<": sql`<`,
  "<=": sql`<=`,
  ">": sql`>`,
  ">=": sql`>=`,
};

/** A value inside a list or an object, where a value that is not there is a null. `COALESCE` would compute it twice. */
function Item(value: Sql): Sql {
  return sql`ISNULL(${WholeText(value)}, ${JSON_NULL})`;
}

/** Names in the order of their UTF-16 units, which every object the module writes holds them in. */
function InOrder<T>(
  entries: readonly T[],
  nameOf: (entry: T) => string,
): readonly T[] {
  return [...entries].sort((left, right) =>
    nameOf(left) < nameOf(right) ? -1 : 1,
  );
}

/** The JSON texts of values that are all constants, or nothing where one is computed. */
function ConstantTexts(values: readonly Sql[]): string[] | undefined {
  const texts = values.map((value) =>
    IsNull(value) ? "null" : ConstantOf(value)?.carried,
  );
  return texts.every(IsString) ? texts : undefined;
}

/** A document or a list of constants is one itself, so the rows of an insert are still one argument. */
function BuiltObject(entries: readonly (readonly [string, Sql])[]): Sql {
  const ordered = InOrder(entries, ([name]) => name);
  const constant = ConstantTexts(ordered.map(([, value]) => value));
  if (constant) {
    const members = ordered.map(
      ([name], index) => `${JSON.stringify(name)}:${constant[index]}`,
    );
    const text = `{${members.join(",")}}`;
    return members.length === 0
      ? EMPTY_OBJECT
      : TextConstant(param(text), text);
  }
  const items = ordered.flatMap(([name, value], position) => [
    lit(`${position === 0 ? "{" : ","}${JSON.stringify(name)}:`),
    Item(value),
  ]);
  return Concatenated([...items, sql`N'}'`]);
}

function BuiltArray(items: readonly Sql[]): Sql {
  if (items.length === 0) {
    return EMPTY_ARRAY;
  }
  const constant = ConstantTexts(items);
  if (constant) {
    const text = `[${constant.join(",")}]`;
    return TextConstant(param(text), text);
  }
  const parts = items.flatMap((item, position) => [
    position === 0 ? sql`N'['` : sql`N','`,
    Item(item),
  ]);
  return Concatenated([...parts, sql`N']'`]);
}

/** What stands between the brackets of a list or the braces of an object, after a comma; SQL NULL where nothing does. */
function Inside(container: Sql): Sql {
  return sql`(CASE WHEN LEN(${container}) > 2 THEN N',' + SUBSTRING(${container}, 2, LEN(${container}) - 2) END)`;
}

/** Texts that each lead with a comma, or are SQL NULL, between an opening and a closing character. */
function Enclosed(opening: Sql, texts: readonly Sql[], closing: Sql): Sql {
  return sql`CONCAT(${opening}, STUFF(${Concatenated(texts)}, 1, 1, N''), ${closing})`;
}

/** What a document the statement builds is built from. */
interface Building {
  readonly parts: readonly DocumentMember[];
  readonly overflow?: Sql;
}

const buildings = new WeakMap<Sql, Building>();

function Document(parts: readonly DocumentMember[], overflow?: Sql): Sql {
  const built = Built(parts, overflow);
  buildings.set(built, { parts, overflow });
  return built;
}

/** A member that is SQL NULL leaves its text SQL NULL, which a concatenation skips. */
function Built(parts: readonly DocumentMember[], overflow?: Sql): Sql {
  const texts = InOrder(parts, ({ name }) => name).map(
    ({ name, value }) => sql`(${lit(`,${JSON.stringify(name)}:`)} + ${value})`,
  );
  if (overflow) {
    const names = parts.map(({ name }) => name);
    texts.push(OverflowMembers(overflow, names));
  }
  return texts.length === 0
    ? EMPTY_OBJECT
    : Enclosed(sql`N'{'`, texts, sql`N'}'`);
}

/** A key and the end of it, which tells apart two that differ in the spaces before it. */
function Whole(key: Sql): Sql {
  return sql`${key} + ${TEXT_END}`;
}

/** Whether a member's key is none of those given. */
function IsNoneOf(keys: readonly string[]): Sql {
  const names = keys.map((key) => Whole(lit(key)));
  return sql`${Whole(KEY)} NOT IN (${join(names, COMMA)})`;
}

/** Where a member stands in its object. `OPENJSON` answers the members in that order, and does not number them. */
const PLACE = sql`ROW_NUMBER() OVER (ORDER BY (SELECT NULL))`;

/** The keys of an object, the text of each member and its place, as the rows of a select. */
function MembersOf(object: Sql, kept?: Sql): Sql {
  const read = { type: TYPE, value: sql`${VALUE} ${BINARY}` };
  const name = sql`${KEY} ${BINARY}`;
  const where = kept ? sql` WHERE ${kept}` : sql``;
  return sql`SELECT ${name} AS ${KEY}, ${Quoted(name)} + N':' + ${JsonText(read, JSON_NULL)} AS ${VALUE}, ${PLACE} AS ${ORDINAL} FROM OPENJSON(${Guarded(object, "object")})${where}`;
}

/** An object of members given as the rows of selects, its keys in order. The last of a repeated key stays the last. */
function ObjectOf(members: readonly Sql[]): Sql {
  const rows = join(members, sql` UNION ALL `);
  return sql`(SELECT CONCAT(N'{', STRING_AGG(m.${VALUE}, N',') WITHIN GROUP (ORDER BY ${Whole(sql`m.${KEY}`)}, m.${ORDINAL}), N'}') FROM (${rows}) AS m)`;
}

/** A document the statement builds, with values of its own members replaced before it is built. */
function Rebuilt(
  document: Sql,
  entries: readonly (readonly [string, Sql])[],
): Sql | undefined {
  const building = buildings.get(document);
  const set = new Map(entries);
  const replaced = building?.parts.filter(({ name }) => set.has(name));
  if (!building || replaced?.length !== set.size) {
    return undefined;
  }
  const parts = building.parts.map((part) => {
    const value = set.get(part.name);
    return value ? { ...part, value: Item(value) } : part;
  });
  return Document(parts, building.overflow);
}

function SetKeys(
  document: Sql,
  entries: readonly (readonly [string, Sql])[],
): Sql {
  if (entries.length === 0) {
    return document;
  }
  const rebuilt = Rebuilt(document, entries);
  if (rebuilt) {
    return rebuilt;
  }
  const held = sql`d.${VALUE}`;
  const set = entries.map(
    ([key, value]) =>
      sql`SELECT ${lit(key)}, ${WholeText(sql`${lit(`${JSON.stringify(key)}:`)} + ${Item(value)}`)}, 0`,
  );
  const built = ObjectOf([
    MembersOf(held, IsNoneOf(entries.map(([key]) => key))),
    ...set,
  ]);
  return sql`(SELECT CASE WHEN ${held} IS NOT NULL THEN ${built} END FROM ${HeldRow({ value: document })} AS d)`;
}

/**
 * What {@link Inside} answers of a stored object without the keys. `OPENJSON` reads the object once
 * for all of them, where `JSON_MODIFY` reads it once for each.
 */
function OverflowMembers(overflow: Sql, keys: readonly string[]): Sql {
  if (keys.length === 0) {
    return Inside(overflow);
  }
  const rest = WithHeld(RemoveSpelled(overflow, keys), OPAQUE, Inside);
  return sql`(CASE WHEN LEN(${overflow}) > 2 THEN ${rest} END)`;
}

/** An object without the keys, however its text spells them. */
function RemoveSpelled(document: Sql, keys: readonly string[]): Sql {
  const held = sql`d.${VALUE}`;
  const built = ObjectOf([MembersOf(held, IsNoneOf(keys))]);
  return sql`(SELECT CASE WHEN ${held} IS NOT NULL THEN ${built} END FROM ${HeldRow({ value: document })} AS d)`;
}

function RemoveKeys(document: Sql, keys: readonly string[]): Sql {
  const spelled = keys.filter(MayBeEscaped);
  const rest =
    spelled.length === 0 ? document : RemoveSpelled(document, spelled);
  return keys
    .filter((key) => !MayBeEscaped(key))
    .reduce(
      (left, key) => sql`JSON_MODIFY(${left}, ${lit(PathTo([key]))}, NULL)`,
      rest,
    );
}

/** `JSON_MODIFY` fails on the text of a scalar, so it is asked of an object only. */
function Without(value: Sql, keys: readonly string[], alias: string): Sql {
  const kept = sql`${ident(alias)}.${VALUE}`;
  return sql`(SELECT CASE WHEN ${Is(kept, ["object"])} THEN ${RemoveKeys(kept, keys)} END FROM ${HeldRow({ value })} AS ${ident(alias)})`;
}

function ShallowMerge(left: Sql, right: Sql, alias: string): Sql {
  const name = ident(alias);
  const onto = sql`${name}.${ident("l")}`;
  const from = sql`${name}.${ident("r")}`;
  const isTaken = sql`${Whole(KEY)} NOT IN (SELECT ${Whole(KEY)} FROM OPENJSON(${Guarded(from, "object")}))`;
  const merged = ObjectOf([MembersOf(from), MembersOf(onto, isTaken)]);
  return sql`(SELECT CASE WHEN NOT (${Is(onto, ["object"])} AND ${Is(from, ["object"])}) THEN NULL WHEN ${from} = ${EMPTY_OBJECT} THEN ${onto} WHEN ${onto} = ${EMPTY_OBJECT} THEN ${from} ELSE ${merged} END FROM ${HeldRow({ l: left, r: right })} AS ${name})`;
}

/** The text of a list, off the texts of its elements with a comma between them. */
function Listed(elements: Sql): Sql {
  return sql`(N'[' + ${elements} + N']')`;
}

/**
 * The elements without any two equal ones, each where it first stood. `STRING_AGG` takes no
 * `DISTINCT`, so the whole list is read back; an element stands in it as a list of its own, which
 * is empty for an absent value and tells it from a null.
 */
function CollectDistinct(element: Sql, kept?: Sql): Sql {
  const item = WholeText(sql`CONCAT(N'[', ${element}, N']')`);
  const taken = kept ? sql`CASE WHEN ${kept} THEN ${item} END` : item;
  const whole = sql`d.${VALUE}`;
  const one = sql`CASE WHEN ${whole} = ${EMPTY_ARRAY} THEN ${JSON_NULL} ELSE SUBSTRING(${whole}, 2, LEN(${whole}) - 2) END`;
  const text = sql`${VALUE} ${BINARY}`;
  const each = sql`SELECT ${text} AS ${VALUE}, MIN(CAST(${KEY} AS int)) AS ${ORDINAL} FROM OPENJSON(${Listed(sql`STRING_AGG(${taken}, N',')`)}) GROUP BY ${text}`;
  return sql`(SELECT ISNULL(${Listed(sql`STRING_AGG(${one}, N',') WITHIN GROUP (ORDER BY d.${ORDINAL})`)}, ${EMPTY_ARRAY}) FROM (${each}) AS d)`;
}

/**
 * `STRING_AGG` skips SQL NULL and answers it over no row; a list holds the first and is empty for
 * the second. `COALESCE` would spell the aggregate twice, and the server refuses two that sort by
 * expressions.
 */
function Collect(
  element: Sql,
  ordinal: Sql | undefined,
  distinct: boolean,
  kept?: Sql,
): Sql {
  if (distinct) {
    return CollectDistinct(element, kept);
  }
  const item = WholeText(Item(element));
  const taken = kept ? sql`CASE WHEN ${kept} THEN ${item} END` : item;
  const order = ordinal ? sql` WITHIN GROUP (ORDER BY ${ordinal})` : sql``;
  return sql`ISNULL(${Listed(sql`STRING_AGG(${taken}, N',')${order}`)}, ${EMPTY_ARRAY})`;
}

/**
 * `OPENJSON` numbers a list's elements from 0, and gives an object's members in the order of its
 * text, which nothing but their place in the stream tells. An aggregate takes no operand that holds
 * a subselect, so each row's is brought in as a column.
 */
function WalkRows(kind: WalkKind, source: Sql, alias: string): Walk {
  const relation = ident(alias);
  const held = sql`s.${VALUE}`;
  const isList = kind === "elements";
  const ordinal = isList ? sql`CAST(j.${KEY} AS int) + 1` : PLACE;
  const from = sql`(SELECT j.${KEY} ${BINARY} AS ${KEY}, j.${TYPE}, j.${VALUE} ${BINARY} AS ${VALUE}, ${ordinal} AS ${ORDINAL} FROM ${HeldRow({ value: source })} AS s CROSS APPLY OPENJSON(${Guarded(held, isList ? "array" : "object")}) AS j)`;
  const read = {
    type: sql`${relation}.${TYPE}`,
    value: sql`${relation}.${VALUE}`,
  };
  const select = (selected: Sql, where?: Sql) =>
    sql`(SELECT ${selected} FROM ${from} AS ${relation}${where ? sql` WHERE ${where}` : sql``})`;
  return {
    from,
    ordinal: sql`${relation}.${ORDINAL}`,
    value: kind === "keys" ? Quoted(sql`${relation}.${KEY}`) : Walked(read),
    select,
    aggregate: (operand, reduce, where) => {
      const computed = sql`c.${VALUE}`;
      const rows = sql`${from} AS ${relation} CROSS APPLY (SELECT ${operand} AS ${VALUE}) AS c`;
      return sql`(SELECT ${reduce(computed)} FROM ${rows}${where ? sql` WHERE ${where}` : sql``})`;
    },
  };
}

function Compare(left: Sql, right: Sql, operator: Ordering): Sql {
  return sql`(${SortKey(left)} ${OPERATORS[operator]} ${SortKey(right)})`;
}

function Same(left: Sql, right: Sql): Sql {
  return sql`EXISTS (SELECT ${SortKey(left)} INTERSECT SELECT ${SortKey(right)})`;
}

/** Whether a list holds a value: SQL NULL for SQL NULL, and false for a value that is no list. */
function Includes(array: Sql, element: Sql, kind?: ScalarKind): Sql {
  const walk = WalkRows("elements", array, "held");
  const sought = SortKey(kind ? Of(element, kind) : element);
  const found = walk.select(sql`1`, sql`${SortKey(walk.value)} = ${sought}`);
  return sql`(CASE WHEN EXISTS ${found} THEN 1 WHEN ${array} IS NOT NULL THEN 0 END = 1)`;
}

/** A value of `kind` as JSON text; SQL NULL stays SQL NULL. */
const WRITTEN: Record<ScalarKind, (value: Sql) => Sql> = {
  text: Quoted,
  float: NumberText,
  bool: (value) =>
    sql`(CASE ${value} WHEN 1 THEN N'true' WHEN 0 THEN N'false' END)`,
  timestamp: (value) => sql`(N'"' + ${IsoText(value)} + N'"')`,
};

/** A constant is written here, so a document of constants is one. */
function Of(value: Sql, kind: ScalarKind): Sql {
  const carried = ConstantOf(value)?.carried ?? null;
  if (carried === null) {
    return Keyed(WRITTEN[kind](value), value, kind);
  }
  switch (kind) {
    case "float":
      return JsonConstant(Number(carried));
    case "timestamp":
      return JsonConstant(`${carried}Z`);
    default:
      return JsonConstant(carried);
  }
}

/** The element at a place, counted from the end where it is negative. */
function At(array: Sql, position: Sql): Sql {
  const read = { type: sql`e.${TYPE}`, value: sql`e.${VALUE} ${BINARY}` };
  const rows = sql`(SELECT ${KEY}, ${TYPE}, ${VALUE}, COUNT(*) OVER () AS ${ORDINAL} FROM ${Opened(array, "array").from}) AS e`;
  const place = sql`(SELECT ROUND(${position}, 0, 1) AS ${VALUE}) AS p`;
  return sql`(SELECT TOP (1) ${JsonText(read, JSON_NULL)} FROM ${rows} CROSS APPLY ${place} WHERE CAST(e.${KEY} AS float) = CASE WHEN p.${VALUE} < 0 THEN e.${ORDINAL} + p.${VALUE} ELSE p.${VALUE} END)`;
}

/** A list, then the elements of another, or a single value. */
function ConcatArrays(left: Sql, right: Sql): Sql {
  const onto = sql`c.${ident("l")}`;
  const from = sql`c.${ident("r")}`;
  const added = sql`(CASE WHEN ${Is(from, ["array"])} THEN ${Inside(from)} ELSE N',' + ${from} END)`;
  const joined = Enclosed(sql`N'['`, [Inside(onto), added], sql`N']'`);
  return sql`(SELECT CASE WHEN ${onto} IS NOT NULL AND ${from} IS NOT NULL THEN ${joined} END FROM ${HeldRow({ l: left, r: right })} AS c)`;
}

/**
 * The separators are put out of the way first, so the text is escaped once and whole; each then
 * becomes the end of one string and the start of the next.
 */
function Split(
  text: Sql,
  separator: string,
  limit: number | undefined,
  alias: string,
): Sql {
  const whole = WholeText(text);
  const cut =
    separator === ""
      ? whole
      : sql`REPLACE(${whole}, ${param(separator)}, ${CUT})`;
  const pieces = sql`(N'[' + REPLACE(${Quoted(cut)}, ${CUT}, N'","') + N']')`;
  if (limit === undefined) {
    return pieces;
  }
  const relation = ident(alias);
  const piece = Quoted(sql`${relation}.${VALUE} ${BINARY}`);
  const first = sql`SELECT ISNULL(${Listed(sql`STRING_AGG(${piece}, N',') WITHIN GROUP (ORDER BY CAST(${relation}.${KEY} AS int))`)}, ${EMPTY_ARRAY}) FROM OPENJSON(${pieces}) AS ${relation} WHERE CAST(${relation}.${KEY} AS int) < ${int(limit)}`;
  return sql`(CASE WHEN ${text} IS NOT NULL THEN (${first}) END)`;
}

/**
 * JSON as minified text, the keys of each object in the order of their UTF-16 units. SQL Server had
 * no type for it before 2025, and its functions all take text.
 */
export const JSON_SYNTAX: JsonSyntax = {
  member: Member,
  texts: JSON_TEXTS,
  dynamicMember: DynamicMember,
  is: Is,
  as: As,
  keyColumns: KEY_COLUMNS,
  compare: Compare,
  order: (value) => [SortKey(value)],
  same: Same,
  canonicalNumber: CanonicalNumber,
  of: Of,
  parse: WholeText,
  text: (value) => value,
  null: JSON_NULL,
  present: Present,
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
    sql`EXISTS (SELECT 1 FROM ${Opened(document, "object").from} WHERE ${Whole(KEY)} = ${Whole(lit(key))})`,
  includes: Includes,
  keyHolds: (key, value) =>
    sql`(${Compare(key, value, "=")} OR ${Includes(key, value)})`,
  indexedElements: (column) => column,
  truthy: (value) =>
    sql`(${value} NOT IN (N'null', N'false', N'0', N'0.0', N'-0', N'-0.0', N'""'))`,
  collect: Collect,
  collectsDistinct: true,
  length: (container) =>
    sql`(SELECT CASE WHEN l.${VALUE} IS NOT NULL THEN (SELECT COUNT(*) FROM OPENJSON(CASE WHEN ${Is(sql`l.${VALUE}`, ["array", "object"])} THEN l.${VALUE} END)) END FROM ${HeldRow({ value: container })} AS l)`,
  at: At,
  concatArrays: ConcatArrays,
  shallowMerge: ShallowMerge,
  split: Split,
  walk: WalkRows,
};
