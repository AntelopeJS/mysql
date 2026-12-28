import type { CatalogColumn, Conversion } from "../external";
import {
  HoldsSubselect,
  type Sql,
  int,
  join,
  sql,
  stored,
} from "../../statement";
import { HeldRow } from "./held-row";
import { BINARY, InCollation } from "./text";

/** The types that compare with nothing, being older than text of any length or having no order. */
export const UNCOMPARED: ReadonlySet<string> = new Set([
  "text",
  "ntext",
  "xml",
]);

export type Value = (value: Sql) => Sql;
/** What a value goes through for one column, by the column's own type. */
export type ForColumn<T> = (column: CatalogColumn) => T;

export const Bare: Value = (value) => value;

export const Always =
  <T>(value: T): ForColumn<T> =>
  () =>
    value;

/** The column's own type, as the catalog spells it. */
export function TypeOf({ native }: CatalogColumn): Sql {
  return stored(native);
}

const LENGTH = /\((\w+)\)$/;

/** The characters or bytes a sized type holds; none for one of any length. */
export function LengthOf({ native }: CatalogColumn): number | undefined {
  const [, length] = LENGTH.exec(native) ?? [];
  return length === undefined || length === "max" ? undefined : Number(length);
}

const FIXED = /^n?char$/;
const NARROW = /^(?:var)?char$|^text$/;

/** The most characters a sized `nvarchar` holds. A sized `varchar` holds twice as many. */
const SIZED_CHARS = 4000;

/** The text of a column in the module's collation, whatever its own takes for equal, and with no padding. */
export const TextOf: ForColumn<Value> = (column) => {
  const isSized = (LengthOf(column) ?? Infinity) <= SIZED_CHARS;
  const type = isSized
    ? sql`nvarchar(${int(SIZED_CHARS)})`
    : sql`nvarchar(max)`;
  return (value) => {
    const whole = FIXED.test(column.dataType) ? sql`RTRIM(${value})` : value;
    return sql`(CAST(${whole} AS ${type}) ${BINARY})`;
  };
};

/** A text in the collation of a column, where it has one. */
const CollatedAs: ForColumn<Value> = ({ collation }) => {
  if (collation === null) {
    return Bare;
  }
  const collate = sql`COLLATE ${stored(collation)}`;
  return (value) => InCollation(value, collate);
};

/**
 * Text as a text column compares it: in the column's collation, and in its code page where it has
 * one, which is what keeps the column's index serving the comparison. A value the code page cannot
 * hold is SQL NULL, so it matches nothing rather than the question marks a conversion leaves.
 */
export const TextIn: ForColumn<Conversion | undefined> = (column) => {
  if (UNCOMPARED.has(column.dataType)) {
    return undefined;
  }
  const collated = CollatedAs(column);
  if (!NARROW.test(column.dataType)) {
    return collated;
  }
  const type =
    LengthOf(column) === undefined ? sql`varchar(max)` : sql`varchar(8000)`;
  return (other) => {
    const held = sql`CAST(${collated(other)} AS ${type})`;
    return sql`(CASE WHEN CAST(${held} AS nvarchar(max)) ${BINARY} = ${InCollation(other, BINARY)} THEN ${held} END)`;
  };
};

const BIGINT_LEAST = sql`CAST(-9223372036854775808 AS bigint)`;
const BIGINT_MOST = sql`CAST(9223372036854775807 AS bigint)`;
/** 2^63 as a `float`, one past the greatest `bigint`, and the least one is its negative. */
const BIGINT_END = sql`9223372036854775808e0`;

const ROUNDINGS: ReadonlyMap<string, Sql> = new Map([
  [">", sql`FLOOR`],
  ["<=", sql`FLOOR`],
  [">=", sql`CEILING`],
  ["<", sql`CEILING`],
]);

/**
 * A number compared with an integer column, as a whole number of the widest type, so the column's
 * index serves it. An ordering rounds toward the operator, and equality keeps only a whole number.
 * An ordering against a number past every `bigint` takes the last one on that side, which stands for
 * that number itself.
 */
export const IntegerNumber: Conversion = (other, operator) => {
  const rounding = ROUNDINGS.get(operator);
  return rounding
    ? sql`(CASE WHEN ${other} >= ${BIGINT_END} THEN ${BIGINT_MOST} WHEN ${other} < -${BIGINT_END} THEN ${BIGINT_LEAST} ELSE TRY_CAST(${rounding}(${other}) AS bigint) END)`
    : sql`TRY_CAST(CASE WHEN ${other} = ROUND(${other}, 0, 1) THEN ${other} END AS bigint)`;
};

const MOST_DIGITS = 38;
const MONEY_SCALE = 4;
/** The decimals a comparison keeps beside the column's own, so that a number with more of them equals none. */
const MORE_DIGITS = 6;

interface DecimalSize {
  readonly precision: number;
  readonly scale: number;
}

const SIZE = /\((\d+),(\d+)\)$/;

function SizeOf({ native, dataType }: CatalogColumn): DecimalSize {
  const [, precision, scale] = SIZE.exec(native) ?? [];
  return precision === undefined
    ? { precision: dataType === "money" ? 19 : 10, scale: MONEY_SCALE }
    : { precision: Number(precision), scale: Number(scale) };
}

/** The decimals of a number wide enough for the column's whole digits: more than it has where they fit. */
function WiderScale(column: CatalogColumn): number {
  const { precision, scale } = SizeOf(column);
  return Math.min(MOST_DIGITS - (precision - scale), scale + MORE_DIGITS);
}

const WiderDecimal: ForColumn<Sql> = (column) =>
  sql`decimal(${int(MOST_DIGITS)}, ${int(WiderScale(column))})`;

/** The digits that spell a `float`: the fewest of these that read as the same number. */
const SPELLING_DIGITS = [15, 16, 17];

/**
 * A number as the decimal it was written as, and as `rest` where no decimal of the type is it. The
 * server converts a `float` by its binary digits, so `1234567890.12` would be `1234567890.11999989`
 * and equal no decimal column. A number that no subselect computes is not held by an aggregate, past
 * which the optimizer seeks no index.
 */
function AsDecimal(
  number: Sql,
  type: Sql,
  rest: (value: Sql, cast: Sql) => Sql,
): Sql {
  const value = sql`h.[value]`;
  const whole = sql`FLOOR(LOG10(NULLIF(ABS(${value}), 0)))`;
  const cast = sql`TRY_CAST(${value} AS ${type})`;
  const spellings = SPELLING_DIGITS.map(
    (digits) =>
      sql`TRY_CAST(STR(${value}, 38, CAST(${int(digits - 1)} - ${whole} AS int)) AS ${type})`,
  );
  const read = [...spellings, cast].map(
    (spelled) => sql`WHEN CAST(${spelled} AS float) = ${value} THEN ${spelled}`,
  );
  const held = HeldRow(
    { value: number },
    HoldsSubselect(number) ? [number] : [],
  );
  return sql`(SELECT CASE ${join(read, sql` `)} ELSE ${rest(value, cast)} END FROM ${held} AS h)`;
}

/**
 * The last decimal of the scale, on the side a number too large for any decimal is. A `CASE` takes
 * one type for all its branches, and a literal of another scale would round the others to it.
 */
function PastAll(value: Sql, scale: number): Sql {
  const most = stored(
    `${"9".repeat(MOST_DIGITS - scale)}.${"9".repeat(scale)}`,
  );
  return sql`CASE WHEN ${value} > 0 THEN ${most} WHEN ${value} < 0 THEN -${most} END`;
}

/**
 * A number as a decimal column compares with it. An equality takes the column's own type, which an
 * index serves in any join, and equals nothing where that type does not hold the number.
 */
export const DecimalNumber: ForColumn<Conversion> = (column) => {
  const own = TypeOf(column);
  const wider = WiderDecimal(column);
  const scale = WiderScale(column);
  return (other, operator) =>
    operator === "="
      ? AsDecimal(other, own, () => sql`NULL`)
      : AsDecimal(
          other,
          wider,
          (value, cast) => sql`COALESCE(${cast}, ${PastAll(value, scale)})`,
        );
};

/** A number a write gives a decimal column, which refuses one it does not hold. */
export const WrittenDecimal: ForColumn<Value> = (column) => {
  const type = WiderDecimal(column);
  return (value) => AsDecimal(value, type, (_, cast) => cast);
};

/** `real` equality: the number as the `real` the column stores, since 0.1 is not. */
export const RealNumber: Conversion = (other, operator) =>
  operator === "=" ? sql`CAST(${other} AS real)` : other;

/** `TRY_CAST` reads a text of nothing or of a sign alone as 0. */
function Spelled(digits: Sql, type: ForColumn<Sql>): ForColumn<Conversion> {
  return (column) => {
    const target = type(column);
    return (other) => {
      const text = InCollation(other, BINARY);
      return sql`TRY_CAST(CASE WHEN ${text} LIKE N'%[0-9]%' AND ${text} NOT LIKE ${digits} THEN ${other} END AS ${target})`;
    };
  };
}

export const IntegerText = Spelled(sql`N'%[^-+0-9]%'`, Always(sql`bigint`));
export const DecimalText = Spelled(sql`N'%[^-+.0-9]%'`, WiderDecimal);
export const FlagText = Spelled(sql`N'%[^01]%'`, Always(sql`bit`));

const GUID_CHARS = 36;

/** The server reads a text that goes on after an identifier as the identifier. */
export const GuidText: Conversion = (other) =>
  sql`TRY_CONVERT(uniqueidentifier, CASE WHEN LEN(${other}) = ${int(GUID_CHARS)} THEN ${other} END)`;

/** The styles that spell a date as `yyyy-mm-dd`, an instant as ISO 8601, and one with an offset in UTC. */
const DAY_STYLE = sql`23`;
const INSTANT_STYLE = sql`126`;
const OFFSET_STYLE = sql`127`;

const StyleOf: ForColumn<Sql> = ({ dataType }) => {
  switch (dataType) {
    case "date":
      return DAY_STYLE;
    case "datetimeoffset":
      return OFFSET_STYLE;
    default:
      return INSTANT_STYLE;
  }
};

export const InstantAsText: ForColumn<Value> = (column) => {
  const style = StyleOf(column);
  return (value) => sql`(CONVERT(nvarchar(40), ${value}, ${style}) ${BINARY})`;
};

export const InstantText: ForColumn<Conversion> = (column) => {
  const type = TypeOf(column);
  const style = StyleOf(column);
  return (other) => sql`TRY_CONVERT(${type}, ${other}, ${style})`;
};

export const NumberAsText: Value = (value) =>
  sql`(CONVERT(nvarchar(60), ${value}) ${BINARY})`;
/** The server spells one in capitals, and JavaScript in small letters. */
export const GuidAsText: Value = (value) => sql`LOWER(${NumberAsText(value)})`;

/** Every `money` and `smallmoney` as the decimal it is. */
export const MoneyAsDecimal: Value = (value) =>
  sql`CAST(${value} AS decimal(19, ${int(MONEY_SCALE)}))`;

/** `money` answers two of its four decimals as a text. */
export const DecimalAsText: ForColumn<Value> = ({ dataType }) =>
  dataType.endsWith("money")
    ? (value) => sql`(CONVERT(nvarchar(60), ${value}, 2) ${BINARY})`
    : NumberAsText;

export const READ_FRACTION_DIGITS = 3;

/** An instant in UTC, at the milliseconds a read answers, which a cast would round to. */
export const InstantOf: ForColumn<Value> = (column) => {
  const isOffset = column.dataType === "datetimeoffset";
  const inUtc: Value = isOffset
    ? (value) => sql`CAST(SWITCHOFFSET(${value}, 0) AS datetime2(7))`
    : Bare;
  const isFiner =
    column.dataType !== "date" &&
    (LengthOf(column) ?? 0) > READ_FRACTION_DIGITS;
  return (value) => {
    const instant = inUtc(value);
    const cut = isFiner
      ? sql`DATEADD(nanosecond, -(DATEPART(nanosecond, ${instant}) % 1000000), ${instant})`
      : instant;
    return sql`CAST(${cut} AS datetime2(3))`;
  };
};

/** The least step of a `datetime`, a three-hundredth of a second, as the milliseconds that move one by one. */
const TICK_MS = sql`3`;

/**
 * An instant as the nearest `datetime` on the side the operator asks for. The type counts in
 * three-hundredths of a second from the year 1753 on.
 */
const DatetimeInstant: Conversion = (other, operator) => {
  const held = sql`COALESCE(TRY_CAST(${other} AS datetime), CAST('1753-01-01T00:00:00' AS datetime))`;
  const read = sql`CAST(${held} AS datetime2(3))`;
  switch (operator) {
    case "=":
      return sql`(CASE WHEN ${read} = ${other} THEN ${held} END)`;
    case ">":
    case "<=":
      return sql`(CASE WHEN ${read} > ${other} AND ${other} >= '1753-01-02' THEN DATEADD(millisecond, -${TICK_MS}, ${held}) WHEN ${other} IS NOT NULL THEN ${held} END)`;
    default:
      return sql`(CASE WHEN ${read} < ${other} THEN DATEADD(millisecond, ${TICK_MS}, ${held}) WHEN ${other} IS NOT NULL THEN ${held} END)`;
  }
};

const InUtc: Value = (value) => sql`TODATETIMEOFFSET(${value}, 0)`;

export const InstantConversion: ForColumn<Conversion> = ({ dataType }) => {
  switch (dataType) {
    case "datetime":
      return DatetimeInstant;
    case "datetimeoffset":
      return InUtc;
    default:
      return Bare;
  }
};

export const WrittenInstant: ForColumn<Value> = (column) => {
  const type = TypeOf(column);
  return column.dataType === "datetimeoffset"
    ? InUtc
    : (value) => sql`CAST(${value} AS ${type})`;
};

/** What the white space around a JSON document is made of. */
const JSON_SPACES = sql`N' ' + NCHAR(9) + NCHAR(10) + NCHAR(13)`;

/** A document is told by its first character, so the spaces before it go. */
export const AsJson: Value = (value) =>
  sql`(TRIM(${JSON_SPACES} FROM CAST(${value} AS nvarchar(max))) ${BINARY})`;

/** Whether the server can make something of a value, which a conversion that fails answers with SQL NULL. */
export function Made(made: Sql): Sql {
  return sql`CASE WHEN ${made} IS NULL THEN 0 ELSE 1 END`;
}

export const TakesText: ForColumn<Value | undefined> = (column) => {
  const length = LengthOf(column);
  const isNarrow = NARROW.test(column.dataType);
  if (length === undefined && !isNarrow) {
    return undefined;
  }
  const collated = CollatedAs(column);
  return (value) => {
    const held = isNarrow
      ? sql`CAST(${collated(value)} AS varchar(max))`
      : value;
    const bytes = (length ?? 0) * (isNarrow ? 1 : 2);
    const tests = [
      ...(length === undefined
        ? []
        : [sql`DATALENGTH(${held}) <= ${int(bytes)}`]),
      ...(isNarrow
        ? [
            sql`CAST(${held} AS nvarchar(max)) ${BINARY} = ${InCollation(value, BINARY)}`,
          ]
        : []),
    ];
    return sql`CASE WHEN ${join(tests, sql` AND `)} THEN 1 ELSE 0 END`;
  };
};

/** The least and the greatest number each integer type holds, those of a `bigint` as a `float` names them. */
const INTEGER_RANGES: ReadonlyMap<string, readonly [Sql, Sql]> = new Map([
  ["tinyint", [sql`0`, sql`255`]],
  ["smallint", [sql`-32768`, sql`32767`]],
  ["int", [sql`-2147483648`, sql`2147483647`]],
]);
const BIGINT_RANGE = [
  sql`-9223372036854775808e0`,
  sql`9223372036854774784e0`,
] as const;

export const TakesWhole: ForColumn<Value> = ({ dataType }) => {
  const [least, most] = INTEGER_RANGES.get(dataType) ?? BIGINT_RANGE;
  return (value) =>
    sql`CASE WHEN ${value} = ROUND(${value}, 0, 1) AND ${value} BETWEEN ${least} AND ${most} THEN 1 ELSE 0 END`;
};

export const Takes: ForColumn<Value> = (column) => {
  const type = TypeOf(column);
  return (value) => Made(sql`TRY_CAST(${value} AS ${type})`);
};

/** A conversion of text that answers SQL NULL for one the column does not take. */
export const TakesSpelling =
  (conversion: ForColumn<Conversion>): ForColumn<Value> =>
  (column) => {
    const convert = conversion(column);
    const type = TypeOf(column);
    return (value) => Made(sql`TRY_CAST(${convert(value, "=")} AS ${type})`);
  };
