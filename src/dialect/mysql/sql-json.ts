import type {
  DocumentMember,
  JsonSyntax,
  KeyColumnSyntax,
  ScalarKind,
  Walk,
  WalkKind,
} from "../sql-types";
import type { Ordering } from "../../implementations/database/json";
import { type Sql, ident, int, join, lit, param, sql } from "../../statement";
import {
  type Flavour,
  type Held,
  HeldRead,
  Holdable,
  type MemberPath,
} from "./flavour";
import { LastMembers, MissesMembers } from "./sql-last-members";
import { PlainWalkReads } from "../plain-walk";
import { IsoText, ParseInstant } from "./sql-time";
import { KeyColumnsOf, KindTagged, RankedNumber } from "./sql-key-columns";
import { Is, Unquoted } from "./sql-json-kinds";

const COMMA = sql`, `;
const EMPTY_OBJECT = sql`JSON_OBJECT()`;

/**
 * One `JSON_EXTRACT` for the whole path. A chain of one per key builds each intermediate value, a
 * subdocument for every key but the last, which the server then reads once more.
 */
function Member(flavour: Flavour): JsonSyntax["member"] {
  return (document, ...keys) => {
    const key = keys.at(-1);
    if (key === undefined) {
      return document;
    }
    const path = flavour.keyPath(keys);
    const read = (from: Sql) => sql`JSON_EXTRACT(${from}, ${path})`;
    const member: MemberPath = { document, holder: keys.slice(0, -1), key };
    return flavour.escapedKeys?.member(member, read) ?? read(document);
  };
}

function HasKey(flavour: Flavour): JsonSyntax["hasKey"] {
  return (document, key) => {
    const path = flavour.keyPath([key]);
    const found = (from: Sql) =>
      sql`JSON_CONTAINS_PATH(${from}, 'one', ${path})`;
    const member: MemberPath = { document, holder: [], key };
    return flavour.escapedKeys?.has(member, found) ?? found(document);
  };
}

function Reads(flavour: Flavour): Record<ScalarKind, (value: Sql) => Sql> {
  const jsonTrue = flavour.json(lit("true"));
  return {
    text: (value) =>
      sql`(CASE WHEN ${Is(value, ["string"])} THEN ${Unquoted(value)} END)`,
    float: (value) =>
      sql`(CASE WHEN ${Is(value, ["number"])} THEN CAST(${value} AS DOUBLE) END)`,
    bool: (value) =>
      sql`(CASE WHEN ${Is(value, ["boolean"])} THEN (${value} = ${jsonTrue}) END)`,
    timestamp: (value) =>
      sql`(CASE WHEN ${Is(value, ["string"])} THEN ${ParseInstant(flavour, Unquoted(value))} END)`,
  };
}

const ORDERINGS: Record<Ordering, Sql> = {
  "=": sql`=`,
  "<": sql`<`,
  "<=": sql`<=`,
  ">": sql`>`,
  ">=": sql`>=`,
};

/** 2^53, the least magnitude of two numbers one double holds and equality tells apart. */
const SAFE_BOUND = sql`9007199254740992e0`;

/** 2^64, the double every integer from just below it up to 2^64 - 1 is held by. */
const UNSIGNED_BOUND = sql`18446744073709551616e0`;

/**
 * The exact value of a number from 2^53 to 2^64 in magnitude: an integer's digits where its dedup
 * key is them, and otherwise the shortest decimal of its double, as MySQL compares an integer with a
 * double; 0 for any other value. Two numbers one double holds and equality tells apart, as
 * `9007199254740993` and `9007199254740992e0`, or `18446744073709551615` and `1.8446744073709552e19`,
 * are ordered by these values.
 */
function ExactInteger(flavour: Flavour, value: Sql): Sql {
  const key = flavour.canonicalNumber(value);
  const double = sql`CAST(${value} AS DOUBLE)`;
  return sql`(CASE WHEN NOT ${Is(value, ["number"])} THEN 0 WHEN ABS(${double}) < ${SAFE_BOUND} OR ABS(${double}) > ${UNSIGNED_BOUND} THEN 0 WHEN ${key} REGEXP '^-?[0-9]{1,20}$' THEN CAST(${key} AS DECIMAL(65, 0)) ELSE CAST(${double} AS DECIMAL(65, 0)) END)`;
}

/**
 * Where the server compares JSON as text, equality is the flavour's and an ordering compares the
 * kind's tag, then the number, then the exact integer, which is the order MySQL sorts JSON values in.
 */
function Comparison(flavour: Flavour): JsonSyntax["compare"] {
  const { jsonEquals } = flavour;
  if (!jsonEquals) {
    return (left, right, operator) =>
      sql`${left} ${ORDERINGS[operator]} ${right}`;
  }
  const jsonTrue = flavour.json(lit("true"));
  return (left, right, operator) => {
    if (operator === "=") {
      return jsonEquals(left, right);
    }
    const inclusive = operator === "<=" || operator === ">=";
    const ranked = (value: Sql) =>
      sql`(${KindTagged(value)}, ${RankedNumber(value, jsonTrue)}, ${ExactInteger(flavour, value)})`;
    return flavour.heldOnce(
      [left, right],
      (one, other) =>
        sql`(CASE WHEN ${one} IS NULL OR ${other} IS NULL THEN NULL WHEN ${jsonEquals(one, other)} THEN ${inclusive ? sql`TRUE` : sql`FALSE`} ELSE ${ranked(one)} ${ORDERINGS[operator]} ${ranked(other)} END)`,
    );
  };
}

function Ordered(flavour: Flavour): JsonSyntax["order"] {
  if (!flavour.jsonEquals) {
    return (value) => [value];
  }
  const jsonTrue = flavour.json(lit("true"));
  return (value) => [
    flavour.heldOnce([value], KindTagged),
    flavour.heldOnce([value], (held) => RankedNumber(held, jsonTrue)),
  ];
}

function Sameness(flavour: Flavour): JsonSyntax["same"] {
  const { jsonEquals } = flavour;
  if (!jsonEquals) {
    return (left, right) => sql`(${left} <=> ${right})`;
  }
  return (left, right) =>
    flavour.heldOnce(
      [left, right],
      (one, other) =>
        sql`(CASE WHEN ${one} IS NULL OR ${other} IS NULL THEN ${one} IS NULL AND ${other} IS NULL ELSE ${jsonEquals(one, other)} END)`,
    );
}

/**
 * A boolean becomes a JSON boolean only when the server knows it is one, which a comparison says
 * and a stored `TINYINT(1)` does not.
 */
function Writings(flavour: Flavour): Record<ScalarKind, (value: Sql) => Sql> {
  return {
    text: (value) => flavour.json(sql`JSON_QUOTE(${value})`),
    float: (value) => flavour.number(value),
    bool: (value) => flavour.boolean(sql`(${value}) <> 0`),
    timestamp: (value) => flavour.json(sql`JSON_QUOTE(${IsoText(value)})`),
  };
}

function Entries(entries: readonly (readonly [string, Sql])[]): Sql {
  return join(
    entries.map(([name, value]) => sql`${lit(name)}, ${value}`),
    COMMA,
  );
}

function ObjectText(entries: readonly (readonly [string, Sql])[]): Sql {
  const members = entries.map(
    ([name, value]) =>
      sql`${lit(`${JSON.stringify(name)}:`)}, COALESCE(CAST(${value} AS CHAR), 'null')`,
  );
  return sql`CONCAT('{', ${join(members, sql`, ',', `)}, '}')`;
}

/**
 * A scalar member that is SQL NULL becomes a JSON null in `JSON_OBJECT`, which `JSON_MERGE_PATCH`
 * then drops. A JSON-backed member cannot go through that merge, since it recurses and would drop
 * the nulls inside it too, so each one is added by `JSON_MERGE_PRESERVE` when present: its keys are
 * disjoint from the others', so the merge is a union. The overflow loses the member names first, so
 * a key stored in both places reads as the member.
 */
function Document(
  flavour: Flavour,
  members: readonly DocumentMember[],
  overflow?: Sql,
): Sql {
  const scalars = members.filter((member) => !member.container);
  const parts = [
    sql`JSON_MERGE_PATCH(${EMPTY_OBJECT}, JSON_OBJECT(${Entries(scalars.map((member) => [member.name, member.value]))}))`,
  ];
  for (const member of members.filter((one) => one.container)) {
    parts.push(
      sql`IF(${member.value} IS NULL, ${EMPTY_OBJECT}, JSON_OBJECT(${lit(member.name)}, ${member.value}))`,
    );
  }
  if (overflow) {
    parts.push(
      RemoveKeys(
        flavour,
        overflow,
        members.map((member) => member.name),
      ),
    );
  }
  if (parts.length === 1) {
    return parts[0];
  }
  return sql`JSON_MERGE_PRESERVE(${join(parts, COMMA)})`;
}

function RemoveKeys(
  flavour: Flavour,
  document: Sql,
  keys: readonly string[],
): Sql {
  if (keys.length === 0) {
    return document;
  }
  const paths = keys.map((key) => flavour.keyPath([key]));
  return sql`JSON_REMOVE(${document}, ${join(paths, COMMA)})`;
}

function SetKeys(
  flavour: Flavour,
  document: Sql,
  entries: readonly (readonly [string, Sql])[],
): Sql {
  if (entries.length === 0) {
    return document;
  }
  const pairs = entries.map(
    ([key, value]) => sql`${flavour.keyPath([key])}, ${value}`,
  );
  return sql`JSON_SET(${document}, ${join(pairs, COMMA)})`;
}

/** A path to the one key a statement computes, quoted as {@link Flavour.keyPath} quotes most static ones. */
function DynamicPath(key: Sql): Sql {
  return sql`CONCAT('$.', CAST(JSON_QUOTE(${key}) AS CHAR))`;
}

/** The most an array position is clamped to either way, which no array reaches. */
const POSITION_LIMIT = 2147483647;

/**
 * `$[n]` counts from the start and `$[last-n]` from the end, so a negative position is the
 * distance from the end less one. The position is spelled in each branch.
 */
function At(array: Sql, position: Sql): Sql {
  const clamped = sql`LEAST(GREATEST(TRUNCATE(${position}, 0), ${int(-POSITION_LIMIT - 1)}), ${int(POSITION_LIMIT)})`;
  const index = sql`CAST(${clamped} AS SIGNED)`;
  const path = sql`CONCAT('$[', IF(${index} >= 0, CAST(${index} AS CHAR), CONCAT('last-', CAST(-1 - ${index} AS CHAR))), ']')`;
  return sql`JSON_EXTRACT(${array}, ${path})`;
}

const ORDINAL = ident("ord");
const VALUE = ident("value");
const WALK_COLUMNS = sql`COLUMNS (${ORDINAL} FOR ORDINALITY, ${VALUE} JSON PATH '$')`;

/**
 * An object's keys and its member values come from the server's own order of the object, which is
 * the same for both, so a walk of each lines up element for element.
 */
function WalkTable(kind: WalkKind, source: Sql): Sql {
  switch (kind) {
    case "elements":
      return sql`JSON_TABLE(${source}, '$[*]' ${WALK_COLUMNS})`;
    case "keys":
      return sql`JSON_TABLE(JSON_KEYS(${source}), '$[*]' ${WALK_COLUMNS})`;
    case "members":
      return sql`JSON_TABLE(${source}, '$.*' ${WALK_COLUMNS})`;
  }
}

/**
 * The rows of a walk as one FROM item. Where a subquery inside a table function's argument cannot
 * read an outer query, the source is held in a derived table first, which can, and walked from
 * there: the source of a walk over a walk's result reads the outer row inside a subquery.
 */
function WalkFrom(
  flavour: Flavour,
  kind: WalkKind,
  source: Sql,
  alias: string,
): Sql {
  if (flavour.outerInTableFunction) {
    return WalkTable(kind, source);
  }
  const held: Held = {
    name: "source",
    value: Holdable(flavour, source),
    kind: "json",
  };
  const holder = `${alias}_s`;
  const rows = WalkTable(kind, HeldRead(flavour, holder, held));
  return sql`(SELECT ${ORDINAL}, ${VALUE} FROM ${flavour.holdBare(held)} AS ${ident(holder)}, ${rows} AS ${ident(alias)})`;
}

function WalkRows(
  flavour: Flavour,
  kind: WalkKind,
  source: Sql,
  alias: string,
): Walk {
  const rows = ident(alias);
  const from = WalkFrom(flavour, kind, source, alias);
  return {
    from,
    ordinal: sql`${rows}.${ORDINAL}`,
    value: flavour.tabled(sql`${rows}.${VALUE}`),
    ...PlainWalkReads(sql`${from} AS ${rows}`),
  };
}

/**
 * Each side is held once, so a merge chained N deep spells its operands once rather than 2^N times.
 * The guard is outside the aggregate, which answers a row over no input, so a side that is not an
 * object yields NULL and not `{}`.
 */
function ShallowMerge(
  flavour: Flavour,
  left: Sql,
  right: Sql,
  alias: string,
): Sql {
  const sides: readonly Held[] = [
    { name: "l", value: Holdable(flavour, left), kind: "jsonText" },
    { name: "r", value: Holdable(flavour, right), kind: "jsonText" },
  ];
  const [leftSide, rightSide] = sides.map((side) =>
    HeldRead(flavour, alias, side),
  );
  const keyed = KeyedMerge(leftSide, rightSide, alias);
  const missesMembers = sql`${MissesMembers(flavour, leftSide, `${alias}_a`)} OR ${MissesMembers(flavour, rightSide, `${alias}_b`)}`;
  const merged = flavour.memberKeys
    ? sql`(CASE WHEN ${missesMembers} THEN ${LastMembers(flavour, flavour.memberKeys, leftSide, rightSide, alias)} ELSE ${keyed} END)`
    : keyed;
  const bothObjects = sql`${Is(leftSide, ["object"])} AND ${Is(rightSide, ["object"])}`;
  return sql`(SELECT CASE WHEN ${bothObjects} THEN ${merged} END FROM ${flavour.hold(sides)} AS ${ident(alias)})`;
}

/**
 * The keys of both go through one walk, the left's first, and each key is kept once: a left key
 * only where the right lacks it, since a `JSON_OBJECTAGG` given a key twice may keep both.
 */
function KeyedMerge(leftSide: Sql, rightSide: Sql, alias: string): Sql {
  const keys = ident(`${alias}_k`);
  const name = sql`${keys}.${ident("name")}`;
  const path = DynamicPath(name);
  const fromRight = sql`(${keys}.${ORDINAL} > JSON_LENGTH(JSON_KEYS(${leftSide})))`;
  const value = sql`IF(${fromRight}, JSON_EXTRACT(${rightSide}, ${path}), JSON_EXTRACT(${leftSide}, ${path}))`;
  const kept = sql`${fromRight} OR NOT JSON_CONTAINS_PATH(${rightSide}, 'one', ${path})`;
  const names = sql`JSON_TABLE(JSON_MERGE_PRESERVE(JSON_KEYS(${leftSide}), JSON_KEYS(${rightSide})), '$[*]' COLUMNS (${ORDINAL} FOR ORDINALITY, ${ident("name")} LONGTEXT PATH '$')) AS ${keys}`;
  return sql`(SELECT COALESCE(JSON_OBJECTAGG(${name}, ${value}), ${EMPTY_OBJECT}) FROM ${names} WHERE ${kept})`;
}

/** What a split is written with: the flavour, to hold the text, and the members it builds the array with. */
interface SplitSyntax extends Pick<JsonSyntax, "parse" | "of" | "collect"> {
  readonly flavour: Flavour;
}

/**
 * The server has no split, so the text is counted for its separators and cut once for each piece
 * by `SUBSTRING_INDEX`, which matches in the binary collation like every other comparison here. A
 * row per piece comes from walking a list as long as the count. An empty separator occurs nowhere,
 * so the whole text is the one piece.
 */
function Split(
  json: SplitSyntax,
  text: Sql,
  separator: string,
  limit: number | undefined,
  alias: string,
): Sql {
  const held: Held = { name: "t", value: text, kind: "text" };
  const { flavour } = json;
  const whole = HeldRead(flavour, alias, held);
  const pieces = ident(`${alias}_p`);
  const ordinal = sql`${pieces}.${ORDINAL}`;
  const bound = param(separator);
  const occurrences =
    separator === ""
      ? sql`0`
      : sql`((CHAR_LENGTH(${whole}) - CHAR_LENGTH(REPLACE(${whole}, ${bound}, ''))) DIV ${int(Array.from(separator).length)})`;
  const piece =
    separator === ""
      ? whole
      : sql`SUBSTRING_INDEX(SUBSTRING_INDEX(${whole}, ${bound}, ${ordinal}), ${bound}, -1)`;
  const rows = sql`JSON_TABLE(${json.parse(sql`CONCAT('[', REPEAT('0,', ${occurrences}), '0]')`)}, '$[*]' COLUMNS (${ORDINAL} FOR ORDINALITY))`;
  const kept =
    limit === undefined ? sql`` : sql` WHERE ${ordinal} <= ${int(limit)}`;
  const array = json.collect(json.of(piece, "text"), ordinal, false);
  return sql`(SELECT CASE WHEN ${whole} IS NULL THEN NULL ELSE (SELECT ${array} FROM ${rows} AS ${pieces}${kept}) END FROM ${flavour.hold([held])} AS ${ident(alias)})`;
}

/** The JSON of a family whose every index over JSON or text keys on a generated column. */
export interface FamilyJson extends JsonSyntax {
  readonly keyColumns: KeyColumnSyntax;
}

export function JsonOf(flavour: Flavour): FamilyJson {
  const reads = Reads(flavour);
  const writings = Writings(flavour);
  const text = (value: Sql) => sql`CAST(${value} AS CHAR)`;
  const parse = (value: Sql) => flavour.json(value);
  const of = (value: Sql, kind: ScalarKind) => writings[kind](value);
  return {
    member: Member(flavour),
    texts: {
      member: (document, ...keys) =>
        sql`CAST(${flavour.value(document, flavour.keyPath(keys))} AS CHAR)`,
      orDefault: (value, def) =>
        flavour.valueIsRead
          ? [sql`COALESCE(${join([...value, ...def], COMMA)})`]
          : [...value, ...def],
    },
    dynamicMember: (document, key) =>
      flavour.escapedKeys?.computed(document, key) ??
      sql`JSON_EXTRACT(${document}, ${DynamicPath(key)})`,
    is: Is,
    as: (value, kind) => flavour.heldOnce([value], reads[kind]),
    keyColumns: KeyColumnsOf(flavour, reads),
    compare: Comparison(flavour),
    order: Ordered(flavour),
    same: Sameness(flavour),
    unchanged: flavour.jsonUnchanged,
    canonicalNumber: (value) => flavour.canonicalNumber(value),
    of,
    parse,
    text,
    null: flavour.json(lit("null")),
    present: (value) => flavour.present(value),
    absent: (value) => flavour.absent(value),
    emptyObject: EMPTY_OBJECT,
    emptyArray: sql`JSON_ARRAY()`,
    object: (entries) => sql`JSON_OBJECT(${Entries(entries)})`,
    objectText: ObjectText,
    array: (items) => sql`JSON_ARRAY(${join(items, COMMA)})`,
    document: (members, overflow) => Document(flavour, members, overflow),
    removeKeys: (document, keys) => RemoveKeys(flavour, document, keys),
    without: (value, keys) =>
      sql`(CASE WHEN ${Is(value, ["object"])} THEN ${RemoveKeys(flavour, value, keys)} END)`,
    setKeys: (document, entries) => SetKeys(flavour, document, entries),
    hasKey: HasKey(flavour),
    includes: (array, element) => flavour.includes(array, element),
    keyHolds: (key, value) => flavour.includes(key, value),
    indexedElements: (column) => sql`JSON_EXTRACT(${column}, '$')`,
    truthy: (value) => flavour.truthy(value),
    collect: flavour.collect,
    collectsDistinct: flavour.collectsDistinct,
    inPlace: flavour.inPlace,
    length: (container) => sql`JSON_LENGTH(${container})`,
    at: At,
    concatArrays: (left, right) => sql`JSON_MERGE_PRESERVE(${left}, ${right})`,
    shallowMerge: (left, right, alias) =>
      ShallowMerge(flavour, left, right, alias),
    split: (value, separator, limit, alias) =>
      Split(
        { flavour, parse, of, collect: flavour.collect },
        value,
        separator,
        limit,
        alias,
      ),
    walk: (kind, source, alias) => WalkRows(flavour, kind, source, alias),
    laidInstant: flavour.laidInstant,
  };
}
