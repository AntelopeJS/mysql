import type { ConstantJson, JsonKind, ScalarKind } from "../sql-types";
import {
  IsBoolean,
  IsDocument,
  IsNumber,
  IsString,
} from "../../implementations/database/guards";
import {
  type Sql,
  IsOneTerm,
  int,
  join,
  lit,
  param,
  sql,
} from "../../statement";
import { NULL_OF, TextConstant } from "./constants";
import { HeldRow } from "./held-row";
import { MayBeEscaped } from "./spelled-keys";
import { NumberText } from "./sql-numbers";
import { IsoText, ParseInstant } from "./sql-time";
import { BINARY, TEXT_END, TextSize, WholeText } from "./text";

const COMMA = sql`, `;

/** The numbers `OPENJSON` gives the kinds. */
const TYPES: Record<JsonKind, number> = {
  null: 0,
  string: 1,
  number: 2,
  boolean: 3,
  array: 4,
  object: 5,
};

/** The character the text of a container starts with. */
const OPENINGS = { object: sql`N'{'`, array: sql`N'['` } as const;

/** One JSON value as `OPENJSON` answers it: the number of its kind, and its own text. */
interface ValueRead {
  readonly type: Sql;
  /** A string's own text, a number's or a boolean's, the JSON text of a container, SQL NULL for a null. */
  readonly value: Sql;
}

/** A document, and the keys that lead to a member of it. */
interface MemberRead {
  readonly document: Sql;
  readonly path: readonly string[];
}

/** What {@link Member} built each of its fragments from, so a typed read opens the document once. */
const members = new WeakMap<Sql, MemberRead>();

/** What a walk already read of an element or a member it answers. */
const walked = new WeakMap<Sql, ValueRead>();

/** A member, and the JSON value that stands in for it where it is absent or null. */
interface Fallback {
  readonly member: Sql;
  readonly other: Sql;
}

/** What {@link Present} was asked of, and what {@link OrElse} built each of its fragments from. */
const presents = new WeakMap<Sql, Sql>();
const fallbacks = new WeakMap<Sql, Fallback>();

/** The {@link SortKey} of a JSON value the statement holds as a scalar, or that is a constant. */
const keys = new WeakMap<Sql, Sql>();

/** The columns of `OPENJSON`, which are named apart from any other only inside its own subselect. */
const READ: ValueRead = {
  type: sql`[type]`,
  value: sql`[value] ${BINARY}`,
};

export function PathTo(path: readonly string[]): string {
  return `$${path.map((key) => `.${JSON.stringify(key)}`).join("")}`;
}

/** A value where it is an object or a list, and SQL NULL elsewhere: `OPENJSON` fails on the text of a scalar. */
export function Guarded(value: Sql, kind: keyof typeof OPENINGS): Sql {
  return sql`CASE WHEN LEFT(${value}, 1) = ${OPENINGS[kind]} THEN ${value} END`;
}

/** A document as the source of a `FROM`, and the text the statement reads it again by. */
interface Opening {
  readonly from: Sql;
  readonly document: Sql;
}

/**
 * The rows `OPENJSON` answers of an object or a list, under `path` where there is one. They are
 * guarded by the document's first character, which reads it twice, so one the statement computes is
 * held in a row of its own first. That also lets reads follow each other further than the ten levels
 * a `CASE` nests.
 */
export function Opened(
  document: Sql,
  kind: keyof typeof OPENINGS,
  path?: Sql,
): Opening {
  const isTerm = IsOneTerm(document);
  const held = isTerm ? document : sql`g.[held]`;
  const under = path ? sql`, ${path}` : sql``;
  const opened = sql`OPENJSON(${Guarded(held, kind)}${under})`;
  return {
    from: isTerm
      ? opened
      : sql`${HeldRow({ held: document })} AS g CROSS APPLY ${opened}`,
    document: held,
  };
}

/** The member a fragment reads, or the fragment itself as a document. */
export function ReadOf(value: Sql): MemberRead {
  return members.get(value) ?? { document: value, path: [] };
}

/** A key a list answers to as well, being a place in it. */
const PLACE = /^\d+$/;

/** Where a value is read from: a `FROM`, and what tells its row from the others. */
interface ValueRow {
  readonly from: Sql;
  readonly where?: Sql;
}

/**
 * The one row `OPENJSON` answers for a value, from its `FROM` on. A key named twice answers two, of
 * which the first is read, as `JSON_VALUE` does.
 */
function RowOf({ document, path }: MemberRead): ValueRow {
  const key = path.at(-1);
  if (key === undefined) {
    return { from: sql`OPENJSON(N'[' + ${document} + N']')` };
  }
  const holders = path.slice(0, -1);
  const read = holders.findLastIndex(MayBeEscaped) + 1;
  if (read > 0) {
    const holder = { document, path: path.slice(0, read) };
    return RowOf({
      document: ReadRow(holder, ({ value }) => value, "object"),
      path: path.slice(read),
    });
  }
  const above = holders.length === 0 ? undefined : lit(PathTo(holders));
  const opening = Opened(document, "object", above);
  const named = sql`[key] = ${lit(key)} AND ${TextSize(sql`[key]`)} = ${TextSize(lit(key))}`;
  return {
    from: opening.from,
    where:
      above && PLACE.test(key)
        ? sql`${named} AND LEFT(JSON_QUERY(${Guarded(opening.document, "object")}, ${above}), 1) = N'{'`
        : named,
  };
}

/** Reads a member once: `select` over its row, SQL NULL where it is of another kind than `kind`. */
function ReadRow(
  read: MemberRead,
  select: (read: ValueRead) => Sql,
  kind?: JsonKind,
): Sql {
  const { from, where } = RowOf(read);
  const tests = [
    ...(where ? [where] : []),
    ...(kind ? [sql`${READ.type} = ${int(TYPES[kind])}`] : []),
  ];
  const kept =
    tests.length === 0 ? sql`` : sql` WHERE ${join(tests, sql` AND `)}`;
  return sql`(SELECT TOP (1) ${select(READ)} FROM ${from}${kept})`;
}

/** What `select` answers of a row, SQL NULL where the value is of another kind than `kind`. */
function OfKind(
  read: ValueRead,
  select: (read: ValueRead) => Sql,
  kind?: JsonKind,
): Sql {
  return kind
    ? sql`(CASE WHEN ${read.type} = ${int(TYPES[kind])} THEN ${select(read)} END)`
    : select(read);
}

const MEMBER: ValueRead = {
  type: sql`f.[type]`,
  value: sql`f.[value] ${BINARY}`,
};

/** Reads a member once, and the other value only on the rows where the member is absent or null. */
function ReadEither(
  { member, other }: Fallback,
  select: (read: ValueRead) => Sql,
  kind?: JsonKind,
): Sql {
  const { from, where } = RowOf(ReadOf(member));
  const row = sql`SELECT TOP (1) [type], [value] FROM ${from}${where ? sql` WHERE ${where}` : sql``}`;
  return sql`(SELECT CASE WHEN ${MEMBER.type} <> 0 THEN ${OfKind(MEMBER, select, kind)} ELSE ${Read(other, select, kind)} END FROM (SELECT 1 AS [one]) AS o LEFT JOIN (${row}) AS f ON 1 = 1)`;
}

/** {@link ReadRow} of any value, off the row of a walk where it is one. */
function Read(
  value: Sql,
  select: (read: ValueRead) => Sql,
  kind?: JsonKind,
): Sql {
  const known = walked.get(value);
  if (known) {
    return OfKind(known, select, kind);
  }
  const fallback = fallbacks.get(value);
  return fallback
    ? ReadEither(fallback, select, kind)
    : ReadRow(ReadOf(value), select, kind);
}

/** A text as a JSON string, spelled as `JSON.stringify` does: `STRING_ESCAPE` escapes a slash too. */
export function Quoted(text: Sql): Sql {
  return sql`(N'"' + REPLACE(STRING_ESCAPE(${text}, 'json'), N'\\/', N'/') + N'"')`;
}

/** The JSON text of a value, off the row `OPENJSON` gives it; `none` stands for a null. */
export function JsonText({ type, value }: ValueRead, none: Sql): Sql {
  return sql`(CASE ${type} WHEN 1 THEN ${Quoted(value)} WHEN 0 THEN ${none} ELSE ${value} END)`;
}

/** The JSON text of a value whose number is spelled one way, whichever way the document spells it. */
export function CanonicalNumber(value: Sql): Sql {
  return Read(value, (read) => {
    const number = NumberText(NumberOf(read.value));
    return sql`(CASE ${read.type} WHEN 2 THEN ${number} WHEN 1 THEN ${Quoted(read.value)} WHEN 0 THEN ${JSON_NULL} ELSE ${read.value} END)`;
  });
}

export const JSON_NULL = TextConstant(sql`N'null'`, "null");

export function Member(document: Sql, ...path: readonly string[]): Sql {
  if (path.length === 0) {
    return document;
  }
  const above = ReadOf(document);
  const read = { document: above.document, path: [...above.path, ...path] };
  const value = ReadRow(read, (row) => JsonText(row, JSON_NULL));
  members.set(value, read);
  return value;
}

/** A JSON value, SQL NULL where it is a null. */
export function Present(value: Sql): Sql {
  const present = sql`NULLIF(${value}, ${JSON_NULL})`;
  presents.set(present, value);
  return present;
}

/** A JSON value, or `other` where it is SQL NULL. `ISNULL` would cut the second to the size of the first. */
export function OrElse(value: Sql, other: Sql): Sql {
  const either = sql`ISNULL(${WholeText(value)}, ${other})`;
  const asked = other === JSON_NULL ? value : presents.get(value);
  const fallback = asked && FallbackOf(asked, other);
  if (fallback) {
    fallbacks.set(either, fallback);
  }
  return either;
}

/** The member a value is read from first, and what stands in for it before `other` does. */
function FallbackOf(value: Sql, other: Sql): Fallback | undefined {
  if (members.has(value)) {
    return { member: value, other };
  }
  const inner = fallbacks.get(value);
  return (
    inner && {
      member: inner.member,
      other: OrElse(Present(inner.other), other),
    }
  );
}

/** The value under a key the statement computes, of an object. */
export function DynamicMember(document: Sql, key: Sql): Sql {
  return sql`(SELECT TOP (1) ${JsonText(READ, JSON_NULL)} FROM ${Opened(document, "object").from} WHERE [key] + ${TEXT_END} = (${key}) + ${TEXT_END})`;
}

/** The characters the JSON text of each kind may start with. */
const STARTS: Record<JsonKind, string> = {
  object: "{",
  array: "[",
  string: '"',
  number: "-0123456789",
  boolean: "tf",
  null: "n",
};

/** Whether a value is of one of the kinds, off the first character of a text the statement holds. */
export function Is(value: Sql, kinds: readonly JsonKind[]): Sql {
  if (members.has(value) || walked.has(value) || fallbacks.has(value)) {
    const numbers = kinds.map((kind) => int(TYPES[kind]));
    return sql`${Read(value, ({ type }) => type)} IN (${join(numbers, COMMA)})`;
  }
  const starts = kinds.flatMap((kind) =>
    Array.from(STARTS[kind], (char) => lit(char)),
  );
  return sql`LEFT(${value}, 1) IN (${join(starts, COMMA)})`;
}

/** A number off its JSON text; SQL NULL past what a `float` holds. */
function NumberOf(value: Sql): Sql {
  return sql`TRY_CAST(${value} AS float)`;
}

const TRUE = sql`CAST(1 AS bit)`;
const FALSE = sql`CAST(0 AS bit)`;

const READS: Record<ScalarKind, (value: Sql) => Sql> = {
  text: (value) => Read(value, (read) => read.value, "string"),
  float: (value) => Read(value, (read) => NumberOf(read.value), "number"),
  bool: (value) =>
    Read(
      value,
      (read) =>
        sql`CASE WHEN ${read.value} = N'true' THEN ${TRUE} ELSE ${FALSE} END`,
      "boolean",
    ),
  timestamp: (value) =>
    Read(value, (read) => ParseInstant(read.value), "string"),
};

/** A document's member as a value of `kind`; SQL NULL where it is of another kind, as a null is. */
export function As(value: Sql, kind: ScalarKind): Sql {
  return value === JSON_NULL ? NULL_OF[kind] : READS[kind](value);
}

const HEX = 16;
const BYTES_OF_FLOAT = 8;
const BITS_OF_FLOAT = 64;
const HEX_OF_FLOAT = BYTES_OF_FLOAT * 2;

/** The key of 0, which a negative zero shares. */
const ZERO_KEY = `10${"0".repeat(HEX_OF_FLOAT)}`;

/**
 * A number as a text that sorts among such texts as the number does, and that equal numbers share:
 * the bytes of its `float`, whose order a negative number turns around.
 */
function NumberKey(number: Sql): Sql {
  const bytes = sql`CAST(${number} AS binary(8))`;
  const turned = sql`CAST(CAST(-9223372036854775808 AS bigint) - CAST(${bytes} AS bigint) AS binary(8))`;
  return sql`(CASE WHEN ${number} = 0 THEN ${lit(ZERO_KEY)} WHEN ${number} < 0 THEN N'1-' + CONVERT(nvarchar(16), ${turned}, 2) ELSE N'10' + CONVERT(nvarchar(16), ${bytes}, 2) END)`;
}

/** {@link NumberKey} of a number JavaScript holds. */
function ConstantNumberKey(value: number): string {
  if (value === 0) {
    return ZERO_KEY;
  }
  const bytes = Buffer.alloc(BYTES_OF_FLOAT);
  bytes.writeDoubleBE(value);
  if (value > 0) {
    return `10${bytes.toString("hex").toUpperCase()}`;
  }
  bytes.writeDoubleBE(-value);
  const turned = BigInt.asUintN(BITS_OF_FLOAT, -bytes.readBigUInt64BE());
  const digits = turned.toString(HEX).toUpperCase();
  return `1-${digits.padStart(HEX_OF_FLOAT, "0")}`;
}

function TextKey(text: Sql): Sql {
  return sql`(N'2' + ${text} + ${TEXT_END})`;
}

function BooleanKey(value: Sql): Sql {
  return sql`(CASE WHEN ${value} = 1 THEN N'4' WHEN ${value} = 0 THEN N'3' END)`;
}

/** The sort key of a value off the row `OPENJSON` gives it. */
function KeyOfRow({ type, value }: ValueRead): Sql {
  return sql`(CASE ${type} WHEN 1 THEN ${TextKey(value)} WHEN 2 THEN ${NumberKey(NumberOf(value))} WHEN 3 THEN CASE WHEN ${value} = N'true' THEN N'4' ELSE N'3' END WHEN 4 THEN N'5' + ${value} WHEN 5 THEN N'6' + ${value} ELSE N'0' END)`;
}

/**
 * What a JSON value compares and sorts by: one text that two values share exactly where they are
 * equal, with a null before a number, a string, false, true, a list and an object, in this order.
 * A list and an object sort by their JSON text, whose keys are in order.
 */
export function SortKey(value: Sql): Sql {
  return keys.get(value) ?? Read(value, KeyOfRow);
}

/** Records what a JSON value the statement holds as a scalar of `kind` compares by. */
export function Keyed(json: Sql, value: Sql, kind: ScalarKind): Sql {
  keys.set(json, SCALAR_KEYS[kind](value));
  return json;
}

const SCALAR_KEYS: Record<ScalarKind, (value: Sql) => Sql> = {
  text: TextKey,
  float: NumberKey,
  bool: BooleanKey,
  timestamp: (value) => TextKey(IsoText(value)),
};

/** An element or a member off the walk's row, whose null reads as SQL NULL. */
export function Walked(read: ValueRead): Sql {
  const json = JsonText(read, sql`NULL`);
  walked.set(json, { type: sql`NULLIF(${read.type}, 0)`, value: read.value });
  return json;
}

/** The JSON text of a constant, the keys of every object in the order of their UTF-16 units, so equal values share one. */
function CanonicalText(value: ConstantJson): string {
  if (Array.isArray(value)) {
    return `[${value.map(CanonicalText).join(",")}]`;
  }
  if (!IsDocument(value)) {
    return JSON.stringify(value);
  }
  const written = Object.keys(value)
    .sort((left, right) => (left < right ? -1 : 1))
    .flatMap((key) => {
      const member = value[key];
      return member === undefined
        ? []
        : [`${JSON.stringify(key)}:${CanonicalText(member)}`];
    });
  return `{${written.join(",")}}`;
}

/** What a constant compares by, as {@link SortKey} spells it. */
function ConstantKey(value: ConstantJson, text: string): Sql {
  if (IsString(value)) {
    return TextKey(param(value));
  }
  if (IsNumber(value)) {
    return param(ConstantNumberKey(value));
  }
  if (IsBoolean(value)) {
    return value ? sql`N'4'` : sql`N'3'`;
  }
  if (value === null) {
    return sql`N'0'`;
  }
  return param(`${Array.isArray(value) ? "5" : "6"}${text}`);
}

/** A JSON constant, bound whole as its text. */
export function JsonConstant(value: ConstantJson): Sql {
  const text = CanonicalText(value);
  const bound = TextConstant(param(text), text);
  keys.set(bound, ConstantKey(value, text));
  return bound;
}
