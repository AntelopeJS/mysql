import type {
  BindSyntax,
  Int32Syntax,
  RegexSyntax,
  ScalarKind,
  ScalarSyntax,
} from "../sql-types";
import { type Sql, int, join, lit, param, sql } from "../../statement";
import { BOOLEAN_LOGIC } from "../boolean-logic";
import { PatternTranslator } from "../javascript-pattern";

/** A decimal literal with an optional sign, exponent and surrounding space, and nothing else. */
const NUMERIC_TEXT = lit(
  "^\\s*[+-]?([0-9]+(\\.[0-9]*)?|\\.[0-9]+)([eE][+-]?[0-9]+)?\\s*$",
);

const CASTS: Record<ScalarKind, (value: Sql) => Sql> = {
  text: (value) => sql`((${value})::text)`,
  float: (value) => sql`((${value})::double precision)`,
  bool: (value) => sql`((${value})::boolean)`,
  timestamp: (value) => sql`((${value})::timestamptz)`,
};

const YEAR_DIGITS = 4;

/**
 * An instant as the server reads it whatever its year: ISO 8601 as JavaScript spells it signs a
 * year outside 0 to 9999, where PostgreSQL writes every digit and marks a year before 1 `BC`.
 */
function InstantText(value: Date): string {
  const year = value.getUTCFullYear();
  const rest = value.toISOString().replace(/^[+-]?\d+/, "");
  const digits = String(year < 1 ? 1 - year : year).padStart(YEAR_DIGITS, "0");
  return `${digits}${rest}${year < 1 ? " BC" : ""}`;
}

/** Every value is cast, since the server cannot always tell the type of a parameter from its place. */
const BIND: BindSyntax = {
  text: (value) => sql`(${param(value)}::text)`,
  float: (value) => sql`(${param(value)}::double precision)`,
  bool: (value) => sql`(${param(String(value))}::boolean)`,
  timestamp: (value) =>
    Number.isNaN(value.getTime())
      ? sql`(NULL::timestamptz)`
      : sql`(${param(InstantText(value))}::timestamptz)`,
  json: (value) => sql`(${param(JSON.stringify(value))}::jsonb)`,
};

const TWO_POW_32 = sql`4294967296::numeric`;
const LOW_32_BITS = sql`4294967295`;
const SHIFT_MASK = sql`31`;

/** A number with `NaN` and the infinities, which no integer type can hold, read as absent. */
function Finite(value: Sql): Sql {
  return sql`NULLIF(NULLIF(NULLIF(${value}, 'NaN'::float8), 'Infinity'::float8), '-Infinity'::float8)`;
}

/**
 * The low 32 bits of the truncated number, taken before the cast, so no magnitude overflows it. The
 * number is read through its text, which holds every digit, where a direct cast to `numeric` rounds
 * it to 15.
 */
function ReadInt32(value: Sql): Sql {
  return sql`(mod(trunc(${Finite(value)})::text::numeric, ${TWO_POW_32})::bigint::bit(32)::int)`;
}

function ShiftCount(count: Sql): Sql {
  return sql`(${count} & ${SHIFT_MASK})`;
}

const INT32: Int32Syntax = {
  read: ReadInt32,
  and: (left, right) => sql`(${left} & ${right})`,
  or: (left, right) => sql`(${left} | ${right})`,
  xor: (left, right) => sql`(${left} # ${right})`,
  not: (value) => sql`(~${value})`,
  shiftLeft: (value, count) => sql`(${value} << ${ShiftCount(count)})`,
  shiftRight: (value, count) => sql`(${value} >> ${ShiftCount(count)})`,
  shiftRightUnsigned: (value, count) =>
    sql`((${value}::bigint & ${LOW_32_BITS}) >> ${ShiftCount(count)})`,
};

const BASIC_PLANE_END = 0xffff;

function CodePoint(code: number): string {
  const hex = code.toString(16).toUpperCase();
  return code > BASIC_PLANE_END
    ? `\\U${hex.padStart(8, "0")}`
    : `\\u${hex.padStart(4, "0")}`;
}

const REGEX: RegexSyntax = {
  matchesRendering: true,
  translate: PatternTranslator({ codePoint: CodePoint, endOfInput: "$" }),
  matches: (text, pattern) => sql`(${text} ~ ${pattern})`,
};

export const SCALAR: ScalarSyntax = {
  cast: (value, kind) => CASTS[kind](value),
  boolNumber: (value) => sql`((${value})::int::double precision)`,
  bind: BIND,
  parseNumber: (text) =>
    sql`(CASE WHEN ${text} ~ ${NUMERIC_TEXT} THEN ((${text})::double precision) END)`,
  modulo: (left, right) =>
    sql`mod((${left})::numeric, NULLIF((${right})::numeric, 0))`,
  truncate: (value) => sql`trunc(${value})`,
  ceiling: (value) => sql`CEIL(${value})`,
  greatest: (left, right) => sql`GREATEST(${left}, ${right})`,
  least: (left, right) => sql`LEAST(${left}, ${right})`,
  characters: (text) => sql`CHAR_LENGTH(${text})`,
  upper: (text) => sql`UPPER(${text})`,
  lower: (text) => sql`LOWER(${text})`,
  canonicalFloat: (value) => value,
  documentFloat: (value) =>
    sql`(CASE WHEN abs(${value}) < 'Infinity' THEN ${value} + 0 END)`,
  exactText: (value) => sql`((${value})::text COLLATE "default")`,
  concat: (parts) => sql`(${join(parts, sql` || `)})`,
  left: (text, width) => sql`left(${text}, ${int(width)})`,
  logic: BOOLEAN_LOGIC,
  int32: INT32,
  regex: REGEX,
};
