import type {
  BindSyntax,
  Int32Syntax,
  RegexSyntax,
  ScalarKind,
  ScalarSyntax,
} from "../sql-types";
import { type Sql, int, join, param, sql } from "../../statement";
import {
  BooleanConstant,
  ConstantOf,
  FloatConstant,
  InstantConstant,
  TextConstant,
} from "./constants";
import { HeldRow } from "./held-row";
import { MatchesByLike } from "./like";
import { LOGIC } from "./logic";
import { JsonConstant, OrElse } from "./sql-json-read";
import { NumberText } from "./sql-numbers";
import { IsoText } from "./sql-time";
import {
  BINARY,
  Characters,
  InCollation,
  TEXT_END,
  TextSize,
  WholeText,
} from "./text";
import { IsString } from "../../implementations/database/guards";

/** The text of each kind, as JavaScript writes it. */
const TEXTS: Record<ScalarKind, (value: Sql) => Sql> = {
  text: (value) => value,
  float: NumberText,
  bool: (value) =>
    sql`(CASE ${value} WHEN 1 THEN N'true' WHEN 0 THEN N'false' END)`,
  timestamp: IsoText,
};

/** The text of a value of any type but a kind's own, which `sql_variant` takes at no greater width. */
function AnyText(value: Sql): Sql {
  return sql`CONVERT(nvarchar(4000), ${value})`;
}

const CASTS: Record<ScalarKind, (value: Sql, from?: ScalarKind) => Sql> = {
  text: (value, from) => (from ? TEXTS[from] : AnyText)(value),
  float: (value) => sql`CAST(${value} AS float)`,
  bool: (value) => sql`CAST(${value} AS bit)`,
  timestamp: (value) => sql`CAST(${value} AS datetime2(3))`,
};

const BIND: BindSyntax = {
  text: (value) => TextConstant(param(value), value),
  float: (value) => FloatConstant(param(value), value),
  bool: (value) =>
    BooleanConstant(value ? sql`CAST(1 AS bit)` : sql`CAST(0 AS bit)`, value),
  timestamp: (value) => {
    const isValid = !Number.isNaN(value.getTime());
    const spelled = isValid ? value.toISOString().slice(0, -1) : null;
    return InstantConstant(
      sql`CAST(${param(spelled)} AS datetime2(3))`,
      spelled,
    );
  },
  json: JsonConstant,
};

const TWO_POW_32 = sql`4294967296e0`;

/** The low 32 bits of a whole number, as a signed `int`. */
function Low32(value: Sql): Sql {
  return sql`CAST(CAST(${value} AS binary(4)) AS int)`;
}

/** The low 32 bits of an `int`, counted from 0. */
function Unsigned(value: Sql): Sql {
  return sql`CAST(CAST(${value} AS binary(4)) AS bigint)`;
}

function PowerOf2(count: Sql): Sql {
  return sql`POWER(CAST(2 AS bigint), ${count} & 31)`;
}

/** The remainder is taken before the cast, so no magnitude leaves the range of a `bigint`. */
const INT32: Int32Syntax = {
  read: (value) =>
    sql`(SELECT ${Low32(sql`CAST(i.[value] - ${TWO_POW_32} * FLOOR(i.[value] / ${TWO_POW_32}) AS bigint)`)} FROM ${HeldRow({ value: sql`ROUND(CAST(${value} AS float), 0, 1)` }, [value])} AS i)`,
  and: (left, right) => sql`(${left} & ${right})`,
  or: (left, right) => sql`(${left} | ${right})`,
  xor: (left, right) => sql`(${left} ^ ${right})`,
  not: (value) => sql`(~${value})`,
  shiftLeft: (value, count) =>
    Low32(sql`CAST(${value} AS bigint) * ${PowerOf2(count)}`),
  shiftRight: (value, count) =>
    sql`CAST(FLOOR(CAST(${value} AS float) / ${PowerOf2(count)}) AS int)`,
  shiftRightUnsigned: (value, count) =>
    sql`(${Unsigned(value)} / ${PowerOf2(count)})`,
};

/** `LIKE`, which tells the patterns people search by; a pattern the statement computes needs a server with regular expressions. */
const LIKE: RegexSyntax = {
  matchesRendering: true,
  translate: (pattern) => pattern,
  matchesLiteral: MatchesByLike,
  matches: () => {
    throw new Error(
      "match() takes a pattern the query computes on SQL Server 2025 only, in a database of compatibility level 170: before it SQL Server has no regular expressions, and the module writes a literal pattern as LIKE",
    );
  },
};

/**
 * The remainder of two numbers. SQL Server takes one of whole numbers only, which keeps every digit of
 * theirs, up to the 38 a `decimal` holds.
 */
function Modulo(left: Sql, right: Sql): Sql {
  const a = sql`r.[a]`;
  const b = sql`NULLIF(r.[b], 0)`;
  const isWhole = sql`ABS(${a}) < 1e38 AND ABS(${b}) < 1e38 AND ${a} = ROUND(${a}, 0) AND ${b} = ROUND(${b}, 0)`;
  return sql`(SELECT CASE WHEN ${isWhole} THEN CAST(CAST(${a} AS decimal(38, 0)) % CAST(${b} AS decimal(38, 0)) AS float) ELSE ${a} - ${b} * ROUND(${a} / ${b}, 0, 1) END FROM ${HeldRow({ a: sql`CAST(${left} AS float)`, b: sql`CAST(${right} AS float)` }, [left, right])} AS r)`;
}

/** `TRY_CAST` reads a text of spaces as 0, so a digit is asked for, and nothing a decimal literal does not hold. */
function ParseNumber(text: Sql): Sql {
  return sql`(CASE WHEN ${text} LIKE N'%[0-9]%' AND ${text} NOT LIKE N'%[^-+.0-9eE ]%' THEN TRY_CAST(${text} AS float) END)`;
}

/** Null where either of the two is, which the server's own aggregates leave out. */
function Larger(left: Sql, right: Sql): Sql {
  return sql`(SELECT CASE WHEN r.[a] >= r.[b] THEN r.[a] WHEN r.[a] < r.[b] THEN r.[b] END FROM ${HeldRow({ a: left, b: right })} AS r)`;
}

function Smaller(left: Sql, right: Sql): Sql {
  return sql`(SELECT CASE WHEN r.[a] <= r.[b] THEN r.[a] WHEN r.[a] > r.[b] THEN r.[b] END FROM ${HeldRow({ a: left, b: right })} AS r)`;
}

/** The type `ISNULL` gives its answer, which is that of its first operand. */
const WIDEST: Record<Exclude<ScalarKind, "text">, Sql> = {
  float: sql`float`,
  bool: sql`bit`,
  timestamp: sql`datetime2(7)`,
};

/** A constant stays one, so a list of them is still one argument. */
function Left(text: Sql, width: number): Sql {
  const cut = sql`CAST(${text} AS nvarchar(${int(width)}))`;
  const carried = ConstantOf(text)?.carried;
  return IsString(carried) ? TextConstant(cut, carried.slice(0, width)) : cut;
}

function IsShorter(text: Sql, width: number): boolean {
  const carried = ConstantOf(text)?.carried;
  return IsString(carried) && carried.length < width;
}

export const SCALAR: ScalarSyntax = {
  cast: (value, kind, from) => CASTS[kind](value, from),
  bind: BIND,
  parseNumber: ParseNumber,
  boolNumber: (value) => sql`CAST(${value} AS float)`,
  modulo: Modulo,
  canonicalFloat: (value) =>
    sql`(CASE WHEN ${value} = 0 THEN 0e0 ELSE ${value} END)`,
  documentFloat: (value) => value,
  exactText: (value) => InCollation(value, BINARY),
  textSize: TextSize,
  distinctText: (text) => sql`(${text} + ${TEXT_END})`,
  isShorter: IsShorter,
  orElse: (value, other, kind) => {
    if (kind === "json") {
      return OrElse(value, other);
    }
    const whole =
      kind === "text"
        ? WholeText(value)
        : sql`CAST(${value} AS ${WIDEST[kind]})`;
    return sql`ISNULL(${whole}, ${other})`;
  },
  truncate: (value) => sql`ROUND(${value}, 0, 1)`,
  ceiling: (value) => sql`CEILING(${value})`,
  greatest: Larger,
  least: Smaller,
  characters: Characters,
  upper: (text) => sql`UPPER(${text})`,
  lower: (text) => sql`LOWER(${text})`,
  concat: ([first, ...rest]) =>
    sql`(${join([WholeText(first), ...rest], sql` + `)})`,
  left: Left,
  logic: LOGIC,
  int32: INT32,
  regex: LIKE,
};
