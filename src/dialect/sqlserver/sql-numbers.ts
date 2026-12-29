import { type Sql, int, sql } from "../../statement";
import { HeldRow } from "./held-row";

/** 2^53, up to which a `float` holds every whole number, and past it only some. */
const EVERY_WHOLE = sql`9007199254740992`;

/** The greatest power of ten a `float` holds exactly. */
const EXACT_POWER = 22;

/** The powers of ten from which JavaScript writes a number without an exponent, and with one again. */
const LEAST_PLAIN = -6;
const LEAST_RAISED = 21;

/** The digits `CONVERT` writes a `float` with, which tell every one apart. */
const ALL_DIGITS = 17;

/** What the first 6 of {@link ALL_DIGITS} are counted in; without a cast, a literal this great is a decimal. */
const PAST_SIX = sql`CAST(100000000000 AS bigint)`;

/** The power of ten below which a `float` holds fewer digits, or none. */
const LEAST_POWER = -307;

/** The part of a number that is over 1/2 and under 3/2 of its spacing, so what is left without it is the `float` below. */
const NEXT = sql`1.2e-16`;

/** A positive number held as all its digits: `digits` times ten to the `power`. */
const ALL = sql`w.[digits]`;
const POWER = sql`w.[power]`;
const NUMBER = sql`w.[number]`;
/** How far the `float`s beside the number are. */
const SPACING = sql`w.[spacing]`;

/**
 * Whether {@link ALL} without its last `dropped` digits, which leaves `digits`, reads back as the
 * number. Where a `float` holds both the digits and their power of ten, one product or quotient
 * rounds as a reader of the text does; a `CAST` of the text rounds some ties another way. Elsewhere
 * the digits must be nearer to the number than half its spacing, whichever way all of them round.
 */
function ReadsBack(digits: Sql, dropped: number): Sql {
  const power = sql`(${POWER} + ${int(dropped)})`;
  const whole = sql`CAST(${digits} AS float)`;
  const read = sql`CASE WHEN ${power} < 0 THEN ${whole} / POWER(1e1, -${power}) ELSE ${whole} * POWER(1e1, ${power}) END`;
  const isExact = sql`ABS(${power}) <= ${int(EXACT_POWER)} AND (${digits} <= ${EVERY_WHOLE} OR ${digits} % 2 = 0)`;
  const away = sql`ABS(${ALL} - ${digits} * ${int(10 ** dropped)})`;
  const isNear = sql`${POWER} > ${int(LEAST_POWER)} AND (2 * ${away} + 1) * POWER(1e1, ${POWER}) < ${SPACING}`;
  return sql`1 = CASE WHEN ${isExact} THEN CASE WHEN ${read} = ${NUMBER} THEN 1 END WHEN ${isNear} THEN 1 END`;
}

/**
 * Whether the number is nearer to its first 16 digits than to the 16 above them, or as near to both
 * and the first end with an even digit, which JavaScript then writes. A `decimal` holds a number
 * between 1e-7 and 1e15 past its 17th digit exactly; any other number is taken for as near.
 */
function IsNearerBelow(below: Sql): Sql {
  const exact = sql`REPLACE(CASE WHEN ${NUMBER} < 1e3 THEN CONVERT(nvarchar(50), CAST(${NUMBER} AS decimal(38, 34))) ELSE CONVERT(nvarchar(50), CAST(${NUMBER} AS decimal(38, 22))) END, N'.', N'')`;
  const past = sql`SUBSTRING(${exact}, PATINDEX(N'%[1-9]%', ${exact}) + 16, 20)`;
  const rest = sql`CASE WHEN ${NUMBER} >= 1e-7 AND ${NUMBER} < 1e15 THEN CAST(N'0.' + ${past} AS decimal(21, 20)) ELSE 0.5 END`;
  return sql`${rest} < CASE WHEN ${below} % 2 = 0 THEN 0.50000000000000000001 ELSE 0.5 END`;
}

/**
 * The fewest digits that read back as the number, followed by zeros up to the 17 that always do:
 * 15, then 16, then, past the powers {@link ReadsBack} is exact for, the 6 a plain `CONVERT` writes,
 * then all.
 */
function ShortestDigits(): Sql {
  const fifteen = sql`((${ALL} + 50) / 100)`;
  const above = sql`((${ALL} + 5) / 10)`;
  const below = sql`(${ALL} / 10)`;
  const isBelow = sql`${ALL} % 10 = 5 AND ${ReadsBack(below, 1)} AND (${IsNearerBelow(below)} OR NOT ${ReadsBack(above, 1)})`;
  const isSix = sql`ABS(${POWER}) > ${int(EXACT_POWER)} AND TRY_CAST(CONVERT(nvarchar(32), ${NUMBER}) AS float) = ${NUMBER}`;
  const six = sql`(${ALL} + ${PAST_SIX} / 2) / ${PAST_SIX} * ${PAST_SIX}`;
  return sql`CASE WHEN ${ReadsBack(fifteen, 2)} THEN ${fifteen} * 100 WHEN ${isBelow} THEN ${below} * 10 WHEN ${ReadsBack(above, 1)} THEN ${above} * 10 WHEN ${isSix} THEN ${six} ELSE ${ALL} END`;
}

/** The {@link ShortestDigits} of a number that is not 0, laid out as JavaScript lays them out. */
function ShortestText(number: Sql): Sql {
  const spelled = HeldRow({
    number: sql`ABS(${number})`,
    text: sql`CONVERT(nvarchar(32), ABS(${number}), 3)`,
  });
  const all = HeldRow({
    number: sql`t.[number]`,
    digits: sql`CAST(STUFF(LEFT(t.[text], 18), 2, 1, N'') AS bigint)`,
    power: sql`CAST(SUBSTRING(t.[text], 20, 4) AS int) - ${int(ALL_DIGITS - 1)}`,
    spacing: sql`t.[number] - (t.[number] - t.[number] * ${NEXT})`,
  });
  const shortest = HeldRow({
    digits: sql`CONVERT(nvarchar(32), ${ShortestDigits()})`,
    power: POWER,
  });
  const digits = sql`p.[digits]`;
  const power = sql`p.[power]`;
  const kept = HeldRow({
    digits: sql`REPLACE(RTRIM(REPLACE(${digits}, N'0', N' ')), N' ', N'0')`,
    power: sql`LEN(${digits}) - 1 + ${power}`,
  });
  const figures = sql`f.[digits]`;
  const raise = sql`f.[power]`;
  const whole = sql`${figures} + REPLICATE(N'0', ${raise} + 1 - LEN(${figures}))`;
  const pointed = sql`STUFF(${figures}, ${raise} + 2, 0, N'.')`;
  const small = sql`N'0.' + REPLICATE(N'0', -1 - ${raise}) + ${figures}`;
  const raised = sql`CASE WHEN LEN(${figures}) = 1 THEN ${figures} ELSE STUFF(${figures}, 2, 0, N'.') END + CASE WHEN ${raise} < 0 THEN N'e' ELSE N'e+' END + CONVERT(nvarchar(4), ${raise})`;
  const text = sql`CASE WHEN ${raise} < ${int(LEAST_PLAIN)} OR ${raise} >= ${int(LEAST_RAISED)} THEN ${raised} WHEN ${raise} < 0 THEN ${small} WHEN LEN(${figures}) <= ${raise} + 1 THEN ${whole} ELSE ${pointed} END`;
  return sql`(SELECT CASE WHEN ${number} < 0 THEN N'-' ELSE N'' END + ${text} FROM ${spelled} AS t CROSS APPLY ${all} AS w CROSS APPLY ${shortest} AS p CROSS APPLY ${kept} AS f)`;
}

/**
 * A number as JavaScript writes it, so that a list holding one compares equal to the same list bound
 * as JSON. The whole digits, or the 6 digits a plain `CONVERT` writes, are the same text where they
 * read back as the number, and cost less than {@link ShortestText}.
 */
export function NumberText(number: Sql): Sql {
  const held = sql`n.[value]`;
  const size = sql`ABS(${held})`;
  const short = sql`CONVERT(nvarchar(32), ${held})`;
  const isWhole = sql`${size} <= ${EVERY_WHOLE} AND ${held} = ROUND(${held}, 0)`;
  const isShort = sql`${size} >= 1e-4 AND ${size} < 1e6 AND CAST(${short} AS float) = ${held}`;
  return sql`(SELECT CASE WHEN ${held} IS NULL THEN NULL WHEN ${isWhole} THEN CONVERT(nvarchar(32), CAST(${held} AS bigint)) WHEN ${isShort} THEN ${short} ELSE ${ShortestText(held)} END FROM ${HeldRow({ value: sql`CAST(${number} AS float)` }, [number])} AS n)`;
}
