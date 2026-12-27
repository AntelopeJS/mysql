import type { TimePart, TimeSyntax } from "../sql-time-types";
import { type Sql, sql } from "../../statement";
import { HeldRow } from "./held-row";
import { Local } from "./zones";

const EPOCH = sql`CAST('1970-01-01T00:00:00' AS datetime2(3))`;

/** The epoch milliseconds `datetime2` holds: the years 1 to 9999. */
const EARLIEST_MS = sql`-62135596800000`;
const LATEST_MS = sql`253402300799999`;

/** The spellings of an instant `new Date()` reads: a date, or a date and a time with or without a zone. */
const DATE = sql`N'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`;
const DATE_TIME = sql`N'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9][T ][0-9][0-9]:[0-9][0-9]%'`;

/** 1 January 1900, a Monday. As the number 0 it is a `datetime`, which rounds the instant and starts in 1753. */
const A_MONDAY = sql`CAST('19000101' AS date)`;

/** Counted from a known Monday, since the server's own `weekday` depends on the session. */
function Weekday(moment: Sql): Sql {
  return sql`((DATEDIFF(day, ${A_MONDAY}, ${moment}) % 7 + 7) % 7 + 1)`;
}

const PARTS: Record<TimePart, (moment: Sql) => Sql> = {
  year: (moment) => sql`DATEPART(year, ${moment})`,
  month: (moment) => sql`DATEPART(month, ${moment})`,
  day: (moment) => sql`DATEPART(day, ${moment})`,
  weekday: Weekday,
  dayOfYear: (moment) => sql`DATEPART(dayofyear, ${moment})`,
  hour: (moment) => sql`DATEPART(hour, ${moment})`,
  minute: (moment) => sql`DATEPART(minute, ${moment})`,
  second: (moment) =>
    sql`(DATEPART(second, ${moment}) + DATEPART(millisecond, ${moment}) / 1000e0)`,
  timeOfDay: (moment) =>
    sql`(DATEDIFF(millisecond, CAST(CAST(${moment} AS date) AS datetime2(3)), ${moment}) / 1000e0)`,
};

/**
 * An instant as `Date.prototype.toISOString` spells it. The style that puts the `T` in leaves out the
 * milliseconds of a whole second.
 */
export function IsoText(value: Sql): Sql {
  return sql`(STUFF(CONVERT(nvarchar(23), ${value}, 121), 11, 1, N'T') + N'Z')`;
}

/**
 * An instant with an offset in UTC. `AT TIME ZONE` answers the same, and has the server read its
 * table of time zones first, for a second or more after each start.
 */
export function InUtc(instant: Sql): Sql {
  return sql`CAST(SWITCHOFFSET(${instant}, 0) AS datetime2(3))`;
}

/** Text read as an instant where it spells one, SQL NULL otherwise: the zone it names is taken off, and none is UTC. */
export function ParseInstant(text: Sql): Sql {
  return sql`(CASE WHEN ${text} LIKE ${DATE} OR ${text} LIKE ${DATE_TIME} THEN ${InUtc(sql`TRY_CAST(${text} AS datetimeoffset(3))`)} END)`;
}

/** The days are added apart from the rest, since `DATEADD` takes an `int`. */
function FromEpochMs(value: Sql): Sql {
  const ms = sql`m.[value]`;
  const days = sql`FLOOR(${ms} / 86400000e0)`;
  const moment = sql`DATEADD(millisecond, CAST(${ms} - ${days} * 86400000e0 AS int), DATEADD(day, CAST(${days} AS int), ${EPOCH}))`;
  return sql`(SELECT CASE WHEN ${ms} BETWEEN ${EARLIEST_MS} AND ${LATEST_MS} THEN ${moment} END FROM ${HeldRow({ value: sql`ROUND(CAST(${value} AS float), 0, 1)` }, [value])} AS m)`;
}

export const TIME: TimeSyntax = {
  part: (moment, part, zone) =>
    zone === undefined ? PARTS[part](moment) : Local(moment, zone, PARTS[part]),
  isoText: IsoText,
  toEpochMs: (value) =>
    sql`CAST(DATEDIFF_BIG(millisecond, ${EPOCH}, ${value}) AS float)`,
  fromEpochMs: FromEpochMs,
  parseText: ParseInstant,
};
