import { type Sql, sql } from "../../statement";
import { HeldRow } from "./held-row";

/** The decimals of a number that has some: a `float` of 2^53 or more is whole, which leaves 18 digits before them. */
const FRACTION = sql`decimal(30, 12)`;

/**
 * A number as JavaScript writes it, wherever SQL Server can: a whole one without an exponent, or its
 * 6 digits, or its 12 decimals without the zeros they end with, whichever reads back as the number
 * first. One that none of them holds is written with the 17 digits that tell every `float` apart.
 */
export function NumberText(number: Sql): Sql {
  const held = sql`n.[value]`;
  const short = sql`CONVERT(nvarchar(32), ${held})`;
  const fixed = sql`REPLACE(RTRIM(REPLACE(CONVERT(nvarchar(32), TRY_CAST(${held} AS ${FRACTION})), N'0', N' ')), N' ', N'0')`;
  return sql`(SELECT CASE WHEN ABS(${held}) < 1e18 AND ${held} = ROUND(${held}, 0) THEN CONVERT(nvarchar(32), CAST(${held} AS bigint)) WHEN TRY_CAST(${short} AS float) = ${held} THEN ${short} WHEN TRY_CAST(${fixed} AS float) = ${held} THEN ${fixed} ELSE CONVERT(nvarchar(32), ${held}, 3) END FROM ${HeldRow({ value: sql`CAST(${number} AS float)` }, [number])} AS n)`;
}
