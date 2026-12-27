import type {
  BindSyntax,
  Int32Syntax,
  ScalarKind,
  ScalarSyntax,
} from "../sql-types";
import { type Sql, int, join, param, sql } from "../../statement";
import { BOOLEAN_LOGIC } from "../boolean-logic";
import { JsonConstant } from "./sql-json";

const CASTS: Record<ScalarKind, (value: Sql) => Sql> = {
  text: (value) => sql`ajs_text(${value})`,
  float: (value) => sql`CAST(${value} AS REAL)`,
  bool: (value) => sql`(${value} <> 0)`,
  timestamp: (value) => sql`ajs_instant(ajs_text(${value}))`,
};

/** SQLite holds no type apart from the value's own, so nothing is cast. */
const BIND: BindSyntax = {
  text: param,
  float: param,
  bool: (value) => (value ? sql`1` : sql`0`),
  timestamp: (value) => {
    const ms = value.getTime();
    return Number.isNaN(ms) ? sql`NULL` : param(ms);
  },
  json: JsonConstant,
};

const TWO_POW_32 = sql`4294967296.0`;
const TWO_POW_31 = sql`2147483648`;
const LOW_32_BITS = sql`4294967295`;
const SHIFT_MASK = sql`31`;

/** The low 32 bits of an integer of SQLite, which holds 64, as a signed number of 32. */
function Wrapped(value: Sql): Sql {
  return sql`(((${value} + ${TWO_POW_31}) & ${LOW_32_BITS}) - ${TWO_POW_31})`;
}

function ShiftCount(count: Sql): Sql {
  return sql`(${count} & ${SHIFT_MASK})`;
}

/** The remainder is taken before the cast, so no magnitude leaves the range of an integer. */
const INT32: Int32Syntax = {
  read: (value) =>
    Wrapped(sql`CAST(mod(trunc(${value}), ${TWO_POW_32}) AS INTEGER)`),
  and: (left, right) => sql`(${left} & ${right})`,
  or: (left, right) => sql`(${left} | ${right})`,
  xor: (left, right) => sql`ajs_xor(${left}, ${right})`,
  not: (value) => sql`(~${value})`,
  shiftLeft: (value, count) => Wrapped(sql`(${value} << ${ShiftCount(count)})`),
  shiftRight: (value, count) => sql`(${value} >> ${ShiftCount(count)})`,
  shiftRightUnsigned: (value, count) =>
    sql`((${value} & ${LOW_32_BITS}) >> ${ShiftCount(count)})`,
};

export const SCALAR: ScalarSyntax = {
  cast: (value, kind) => CASTS[kind](value),
  bind: BIND,
  parseNumber: (text) => sql`ajs_number(${text})`,
  boolNumber: (value) => sql`CAST(${value} AS REAL)`,
  modulo: (left, right) => sql`mod(${left}, NULLIF(${right}, 0))`,
  canonicalFloat: (value) => sql`(${value} + 0.0)`,
  documentFloat: (value) =>
    sql`(CASE WHEN abs(${value}) < 9e999 THEN ${value} END)`,
  exactText: (value) => sql`(${value} COLLATE BINARY)`,
  truncate: (value) => sql`trunc(${value})`,
  ceiling: (value) => sql`CEIL(${value})`,
  greatest: (left, right) => sql`max(${left}, ${right})`,
  least: (left, right) => sql`min(${left}, ${right})`,
  characters: (text) => sql`ajs_length(${text})`,
  upper: (text) => sql`ajs_upper(${text})`,
  lower: (text) => sql`ajs_lower(${text})`,
  concat: (parts) => sql`(${join(parts, sql` || `)})`,
  left: (text, width) => sql`substr(${text}, 1, ${int(width)})`,
  logic: BOOLEAN_LOGIC,
  int32: INT32,
  regex: {
    matchesRendering: true,
    translate: (pattern) => pattern,
    matches: (text, pattern) => sql`ajs_matches(${text}, ${pattern})`,
  },
};
