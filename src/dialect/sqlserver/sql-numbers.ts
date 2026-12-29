import { type Sql, int, sql } from "../../statement";
import { HeldRow } from "./held-row";

/** 2^53, up to which a `float` holds every whole number, and past which it holds no fraction. */
const EVERY_WHOLE = sql`9007199254740992`;

/** The part of a number that is over 1/2 and under 3/2 of its spacing, so what is left without it is the `float` below. */
const NEXT = sql`1.2e-16`;

/** The text of a decimal without the zeros it ends with. */
function WithoutZeros(text: Sql): Sql {
  return sql`REPLACE(RTRIM(REPLACE(${text}, N'0', N' ')), N' ', N'0')`;
}

/**
 * A number of 1e-6 or more and under 1e21, without an exponent, in the fewest digits that read back.
 * Those are nearer to it than half of `spacing`, how far the `float`s beside it are; the cast of a
 * long text to a `float` rounds some of them to the one beside.
 */
function PlainText(number: Sql): Sql {
  const size = sql`ABS(${number})`;
  const power = sql`CAST(FLOOR(LOG10(${size})) AS int)`;
  const spacing = sql`(${size} - (${size} - ${size} * ${NEXT}))`;
  const shortest = (type: Sql) => {
    const exact = sql`CAST(${number} AS ${type})`;
    const rounded = (digits: number) =>
      sql`ROUND(${exact}, ${int(digits - 1)} - ${power})`;
    const isRead = (digits: number) =>
      sql`2 * ABS(CAST(${rounded(digits)} - ${exact} AS float)) < ${spacing}`;
    return sql`CONVERT(nvarchar(50), CASE WHEN ${isRead(15)} THEN ${rounded(15)} WHEN ${isRead(16)} THEN ${rounded(16)} ELSE ${rounded(17)} END)`;
  };
  return sql`CASE WHEN ${size} < 1e3 THEN ${WithoutZeros(shortest(sql`decimal(38, 34)`))} WHEN ${size} < ${EVERY_WHOLE} THEN ${WithoutZeros(shortest(sql`decimal(38, 22)`))} ELSE ${shortest(sql`decimal(38, 0)`)} END`;
}

/** The zeros the digits of a text end with, 15 at most, and those its exponent starts with, 2 at most. */
const RAISED_ZEROS: readonly (readonly [Sql, Sql])[] = [
  [sql`N'00000000e'`, sql`N'e'`],
  [sql`N'0000e'`, sql`N'e'`],
  [sql`N'00e'`, sql`N'e'`],
  [sql`N'0e'`, sql`N'e'`],
  [sql`N'e-0'`, sql`N'e-'`],
  [sql`N'e-0'`, sql`N'e-'`],
  [sql`N'e+0'`, sql`N'e+'`],
  [sql`N'e+0'`, sql`N'e+'`],
];

/** Any other number, with an exponent: the first of the server's texts of it that reads back. */
function RaisedText(number: Sql): Sql {
  const short = sql`CONVERT(nvarchar(32), ${number})`;
  const long = sql`CONVERT(nvarchar(32), ${number}, 2)`;
  const all = sql`CONVERT(nvarchar(32), ${number}, 3)`;
  const text = sql`CASE WHEN TRY_CAST(${short} AS float) = ${number} THEN ${short} WHEN TRY_CAST(${long} AS float) = ${number} THEN ${long} ELSE ${all} END`;
  return RAISED_ZEROS.reduce(
    (held, [zeros, none]) => sql`REPLACE(${held}, ${zeros}, ${none})`,
    text,
  );
}

/**
 * A number as JavaScript writes it, so that a list holding one compares equal to the same list bound
 * as JSON; a few numbers in a thousand end with another digit, or one more, and read back as the same
 * number. It is one expression over the held number: a row of its own for each step would be a join,
 * and a document of a few numbers would have the optimizer give up before it tries an index.
 */
export function NumberText(number: Sql): Sql {
  const held = sql`n.[value]`;
  const size = sql`ABS(${held})`;
  const short = sql`CONVERT(nvarchar(32), ${held})`;
  const isWhole = sql`${size} <= ${EVERY_WHOLE} AND ${held} = ROUND(${held}, 0)`;
  const isShort = sql`${size} >= 1e-4 AND ${size} < 1e6 AND CAST(${short} AS float) = ${held}`;
  return sql`(SELECT CASE WHEN ${isWhole} THEN CONVERT(nvarchar(32), CAST(${held} AS bigint)) WHEN ${isShort} THEN ${short} WHEN ${size} >= 1e-6 AND ${size} < 1e21 THEN ${PlainText(held)} ELSE ${RaisedText(held)} END FROM ${HeldRow({ value: sql`CAST(${number} AS float)` }, [number])} AS n)`;
}
