import type {
  BindSyntax,
  ConstantJson,
  Int32Syntax,
  RegexSyntax,
  ScalarKind,
  ScalarSyntax,
} from "../sql-types";
import { type Sql, ident, int, join, lit, param, sql } from "../../statement";
import { BOOLEAN_LOGIC } from "../boolean-logic";
import { PatternTranslator } from "../javascript-pattern";
import type { Flavour } from "./flavour";
import {
  IsBoolean,
  IsNumber,
  IsString,
} from "../../implementations/database/guards";

/** A decimal literal with an optional sign, exponent and surrounding space, and nothing else. */
const NUMERIC_TEXT = lit(
  "^\\s*[+-]?([0-9]+(\\.[0-9]*)?|\\.[0-9]+)([eE][+-]?[0-9]+)?\\s*$",
);

const COMMA = sql`, `;

const CASTS: Record<ScalarKind, (value: Sql) => Sql> = {
  text: (value) => sql`CAST(${value} AS CHAR)`,
  float: (value) => sql`CAST(${value} AS DOUBLE)`,
  timestamp: (value) => sql`CAST(${value} AS DATETIME(6))`,
  bool: (value) => sql`((${value}) <> 0)`,
};

/**
 * Whether a constant's JSON text keeps every number in it. A number JSON cannot spell is written
 * `null` either way, as `JSON.stringify` writes it.
 */
function IsTextExact(
  flavour: Flavour,
  value: ConstantJson | undefined,
): boolean {
  if (
    value === undefined ||
    value === null ||
    IsString(value) ||
    IsBoolean(value)
  ) {
    return true;
  }
  if (IsNumber(value)) {
    return !Number.isFinite(value) || flavour.keepsInText(value);
  }
  const members = Array.isArray(value) ? value : Object.values(value);
  return members.every((member) => IsTextExact(flavour, member));
}

/**
 * A constant as one bound JSON text wherever the text keeps it, so a list of any length is one
 * argument. Any other constant is assembled around each number it holds, bound as a `DOUBLE`, which
 * the server turns into JSON without reading text.
 */
function JsonConstant(flavour: Flavour, value: ConstantJson): Sql {
  if (
    value === null ||
    IsString(value) ||
    IsBoolean(value) ||
    IsTextExact(flavour, value)
  ) {
    return flavour.json(param(JSON.stringify(value)));
  }
  if (IsNumber(value)) {
    return flavour.number(sql`CAST(${param(value)} AS DOUBLE)`);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => JsonConstant(flavour, item));
    return sql`JSON_ARRAY(${join(items, COMMA)})`;
  }
  const members = Object.entries(value).flatMap(([key, member]) =>
    member === undefined
      ? []
      : [sql`${param(key)}, ${JsonConstant(flavour, member)}`],
  );
  return sql`JSON_OBJECT(${join(members, COMMA)})`;
}

/** The last year a `DATETIME` holds. The server reads a date outside its years as NULL, which no comparison finds. */
const LAST_YEAR = 9999;

function InstantText(flavour: Flavour, value: Date): string {
  const year = value.getUTCFullYear();
  if (year < 0 || year > LAST_YEAR) {
    throw new RangeError(
      `${value.toISOString()} is outside the years 0 to ${LAST_YEAR}, which are those this engine holds a date of`,
    );
  }
  return flavour.instantText(value);
}

/**
 * A number is cast to `DOUBLE`, since the driver sends an integer as a `BIGINT`. A boolean goes as
 * 1 or 0 and is compared with 0, which also marks it a boolean wherever the server turns it into
 * JSON. An instant goes as the text the flavour casts to it.
 */
function BindOf(flavour: Flavour): BindSyntax {
  return {
    text: (value) => param(value),
    float: (value) => sql`CAST(${param(value)} AS DOUBLE)`,
    bool: (value) => sql`(${param(value ? 1 : 0)} <> 0)`,
    timestamp: (value) =>
      Number.isNaN(value.getTime())
        ? sql`CAST(NULL AS DATETIME(6))`
        : sql`CAST(${param(InstantText(flavour, value))} AS DATETIME(6))`,
    json: (value) => JsonConstant(flavour, value),
  };
}

const TWO_POW_32 = sql`4294967296`;
const TWO_POW_31 = sql`2147483648`;
const LOW_32_BITS = sql`4294967295`;
const SHIFT_MASK = sql`31`;

/**
 * `ToInt32` over doubles, which hold every integer the arithmetic touches exactly: `MOD` keeps the
 * dividend's sign, so the remainder is lifted by three halves of 2^32 before the second `MOD` and
 * the half is taken off again. The operand is spelled once, however long it is.
 */
function ReadInt32(value: Sql): Sql {
  return sql`CAST(MOD(MOD(TRUNCATE(${value}, 0), ${TWO_POW_32}) + 6442450944, ${TWO_POW_32}) - ${TWO_POW_31} AS SIGNED)`;
}

/**
 * The low 32 bits of a bitwise result as a signed integer. The operators work on 64 unsigned bits,
 * so a negative operand arrives sign-extended and its high bits are masked off before the sign is
 * restored.
 */
function Wrapped(value: Sql): Sql {
  return sql`(CAST((((${value}) & ${LOW_32_BITS}) + ${TWO_POW_31}) MOD ${TWO_POW_32} AS SIGNED) - ${TWO_POW_31})`;
}

function ShiftCount(count: Sql): Sql {
  return sql`(${count} & ${SHIFT_MASK})`;
}

const int32: Int32Syntax = {
  read: ReadInt32,
  and: (left, right) => Wrapped(sql`${left} & ${right}`),
  or: (left, right) => Wrapped(sql`${left} | ${right}`),
  xor: (left, right) => Wrapped(sql`${left} ^ ${right}`),
  not: (value) => Wrapped(sql`~(${value})`),
  shiftLeft: (value, count) => Wrapped(sql`${value} << ${ShiftCount(count)}`),
  shiftRight: (value, count) => Wrapped(sql`${value} >> ${ShiftCount(count)}`),
  shiftRightUnsigned: (value, count) =>
    sql`((${value} & ${LOW_32_BITS}) >> ${ShiftCount(count)})`,
};

/** ICU's flavour, which MariaDB's PCRE2 reads alike. ICU's `$` also matches before a final line terminator. */
const TranslatePattern = PatternTranslator({
  codePoint: (code) =>
    `\\x{${code.toString(16).toUpperCase().padStart(2, "0")}}`,
  endOfInput: "\\z",
});

export function ScalarOf(flavour: Flavour): ScalarSyntax {
  const regex: RegexSyntax = {
    matchesRendering: false,
    translate: TranslatePattern,
    matches: (text, pattern) => flavour.matches(text, pattern),
  };
  return {
    cast: (value, kind) => CASTS[kind](value),
    bind: BindOf(flavour),
    parseNumber: (text) =>
      sql`(CASE WHEN ${text} REGEXP ${NUMERIC_TEXT} THEN CAST(${text} AS DOUBLE) END)`,
    boolNumber: CASTS.float,
    modulo: (left, right) => sql`MOD(${left}, NULLIF(${right}, 0))`,
    canonicalFloat: (value) => sql`(${value} + 0e0)`,
    documentFloat: (value) => value,
    exactText: (value) =>
      sql`(CONVERT(${value} USING utf8mb4) COLLATE ${ident(flavour.binaryCollation)})`,
    truncate: (value) => sql`TRUNCATE(${value}, 0)`,
    ceiling: (value) => sql`CEIL(${value})`,
    greatest: (left, right) => sql`GREATEST(${left}, ${right})`,
    least: (left, right) => sql`LEAST(${left}, ${right})`,
    characters: (text) => sql`CHAR_LENGTH(${text})`,
    upper: (text) => sql`UPPER(${text})`,
    lower: (text) => sql`LOWER(${text})`,
    concat: (parts) => sql`CONCAT(${join(parts, sql`, `)})`,
    left: (text, width) => sql`LEFT(${text}, ${int(width)})`,
    logic: BOOLEAN_LOGIC,
    int32,
    regex,
  };
}
