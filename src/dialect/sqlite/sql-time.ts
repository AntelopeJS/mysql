import type { TimePart, TimeSyntax } from "../sql-time-types";
import { type Sql, lit, param, sql } from "../../statement";

const MS_PER_SECOND = sql`1000.0`;
const MS_PER_DAY = sql`86400000`;

/** The epoch milliseconds JavaScript's `Date` holds, on either side of 1970. */
const LATEST_EPOCH_MS = sql`8640000000000000`;

const FORMATS: Record<Exclude<TimePart, "timeOfDay" | "second">, Sql> = {
  year: sql`'%Y'`,
  month: sql`'%m'`,
  day: sql`'%d'`,
  weekday: sql`'%u'`,
  dayOfYear: sql`'%j'`,
  hour: sql`'%H'`,
  minute: sql`'%M'`,
};

function Formatted(format: Sql, moment: Sql): Sql {
  return sql`strftime(${format}, ${moment} / ${MS_PER_SECOND}, 'unixepoch')`;
}

/** The years and the milliseconds after which the calendar repeats, its days of the week included. */
const CYCLE_YEARS = sql`400`;
const CYCLE_MS = sql`12622780800000`;

/** The instant whole cycles away that `strftime` formats, with the same day and time. */
function WithinCycle(moment: Sql): Sql {
  return sql`((${moment} % ${CYCLE_MS} + ${CYCLE_MS}) % ${CYCLE_MS})`;
}

/** The year of any instant, off the one {@link WithinCycle} answers for it. */
function DistantYear(moment: Sql, within: Sql): Sql {
  const cycles = sql`((${moment} - ${within}) / ${CYCLE_MS})`;
  return sql`(CAST(${Formatted(FORMATS.year, within)} AS INTEGER) + ${CYCLE_YEARS} * ${cycles})`;
}

/** A number read off an instant's text, whatever its year: `strftime` formats the years 0 to 9999 alone. */
function Read(format: Sql, moment: Sql, type: Sql): Sql {
  const read = (from: Sql) => sql`CAST(${Formatted(format, from)} AS ${type})`;
  const within = WithinCycle(moment);
  const distant =
    format === FORMATS.year ? DistantYear(moment, within) : read(within);
  return sql`COALESCE(${read(moment)}, ${distant})`;
}

/** SQLite knows no named zone, so a reading in one is JavaScript's. */
function Part(moment: Sql, part: TimePart, zone?: string): Sql {
  if (zone) {
    return sql`ajs_part(${moment}, ${lit(part)}, ${param(zone)})`;
  }
  switch (part) {
    case "timeOfDay":
      return sql`(((${moment} % ${MS_PER_DAY} + ${MS_PER_DAY}) % ${MS_PER_DAY}) / ${MS_PER_SECOND})`;
    case "second":
      return Read(sql`'%f'`, moment, sql`REAL`);
    default:
      return Read(FORMATS[part], moment, sql`INTEGER`);
  }
}

/** The first instant of the year 0; `strftime` gives an earlier year three digits, which is no ISO 8601. */
const YEAR_0_MS = sql`-62167219200000`;

/**
 * An instant as ISO 8601, by SQLite's own functions alone, so a trigger may spell it: its year, then
 * what `rest` formats. `strftime` does not spell a year outside 0 to 9999, which has a sign and six
 * digits: the rest is then that of the instant whole cycles away that it does.
 */
function Iso(moment: Sql, rest: string): Sql {
  const near = sql`CASE WHEN ${moment} >= ${YEAR_0_MS} THEN ${Formatted(lit(`%Y${rest}`), moment)} END`;
  const within = WithinCycle(moment);
  return sql`COALESCE(${near}, printf('%+07d', ${DistantYear(moment, within)}) || ${Formatted(lit(rest), within)})`;
}

/** Epoch milliseconds as `toISOString` spells them. */
export function IsoText(moment: Sql): Sql {
  return Iso(moment, "-%m-%dT%H:%M:%fZ");
}

/** The day of an {@link IsoText}. */
export function IsoDay(moment: Sql): Sql {
  return Iso(moment, "-%m-%d");
}

/** An instant is stored as its epoch milliseconds, which sort and compare as numbers whatever the year. */
export const TIME: TimeSyntax = {
  part: Part,
  isoText: IsoText,
  toEpochMs: (value) => sql`CAST(${value} AS REAL)`,
  fromEpochMs: (value) =>
    sql`(CASE WHEN abs(${value}) <= ${LATEST_EPOCH_MS} THEN CAST(${value} AS INTEGER) END)`,
  parseText: (text) => sql`ajs_instant(${text})`,
};
