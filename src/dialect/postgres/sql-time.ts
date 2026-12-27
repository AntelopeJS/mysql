import type { TimePart, TimeSyntax } from "../sql-time-types";
import { type Sql, param, sql } from "../../statement";

const UTC = sql`'UTC'`;

/**
 * The epoch milliseconds both `timestamptz` and JavaScript's `Date` can hold. `to_timestamp` fails
 * the statement on a number outside its range.
 */
const EARLIEST_EPOCH_MS = sql`-210866803200000`;
const LATEST_EPOCH_MS = sql`8640000000000000`;

/** Whether text reads as an instant, by the server's own input function, so the cast cannot fail. */
export function ParsesAsInstant(text: Sql): Sql {
  return sql`pg_input_is_valid(${text}, 'timestamptz')`;
}

const FIELDS: Record<Exclude<TimePart, "timeOfDay">, Sql> = {
  year: sql`YEAR`,
  month: sql`MONTH`,
  day: sql`DAY`,
  weekday: sql`ISODOW`,
  dayOfYear: sql`DOY`,
  hour: sql`HOUR`,
  minute: sql`MINUTE`,
  second: sql`SECOND`,
};

const OFFSET = /^[+-]\d\d:\d\d$/;

/** A zone as `AT TIME ZONE` takes it: an offset as an interval, since as text it counts west of UTC. */
function ZoneOf(zone: string): Sql {
  return OFFSET.test(zone)
    ? sql`(${param(zone)}::interval)`
    : sql`(${param(zone)}::text)`;
}

/** Reads the wall clock of a zone, UTC included, so no reading depends on the session's. */
function Part(moment: Sql, part: TimePart, zone?: string): Sql {
  const local = sql`(${moment} AT TIME ZONE ${zone === undefined ? UTC : ZoneOf(zone)})`;
  return part === "timeOfDay"
    ? sql`EXTRACT(EPOCH FROM (${local} - date_trunc('day', ${local})))`
    : sql`EXTRACT(${FIELDS[part]} FROM ${local})`;
}

export const TIME: TimeSyntax = {
  part: Part,
  isoText: (value) =>
    sql`(to_char(${value} AT TIME ZONE ${UTC}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`,
  toEpochMs: (value) =>
    sql`((EXTRACT(EPOCH FROM ${value}) * 1000)::double precision)`,
  fromEpochMs: (value) =>
    sql`(to_timestamp((CASE WHEN ${value} BETWEEN ${EARLIEST_EPOCH_MS} AND ${LATEST_EPOCH_MS} THEN ${value} END) / 1000))`,
  parseText: (text) =>
    sql`(CASE WHEN ${ParsesAsInstant(text)} THEN ((${text})::timestamptz) END)`,
};
