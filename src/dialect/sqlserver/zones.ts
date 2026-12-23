import { type Sql, int, lit, join, sql } from "../../statement";

const MS_PER_SECOND = 1000;
const MS_PER_DAY = 86_400_000;

/** The years whose changes of offset are looked for. An instant outside them takes the offset of the nearest. */
const FIRST_YEAR = 1900;
const LAST_YEAR = 2100;

/** No zone changed its offset twice in so little time and came back to it. */
const STEP_MS = 7 * MS_PER_DAY;

/** The most branches one `CASE` holds: SQL Server nests no more than ten. */
const BRANCHES = 16;

/** An offset in seconds, and the instant it starts at, in epoch milliseconds. */
interface Shift {
  readonly from: number;
  readonly seconds: number;
}

const OFFSET =
  /^(?:GMT|UTC)?(?:(?<sign>[+-])(?<hours>\d\d):?(?<minutes>\d\d)(?::(?<seconds>\d\d))?)?$/;

/** The seconds an offset such as `+02:00` or `GMT-00:09:21` stands for; undefined for any other text. */
function SecondsOf(offset: string): number | undefined {
  const parts = OFFSET.exec(offset)?.groups;
  if (!parts) {
    return undefined;
  }
  const { sign, hours = "0", minutes = "0", seconds = "0" } = parts;
  const total = (Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds);
  return sign === "-" ? -total : total;
}

/** The offset of a zone at an instant, in seconds. */
function Offsets(zone: string): (ms: number) => number {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "longOffset",
  });
  return (ms) => {
    const named = format
      .formatToParts(ms)
      .find((part) => part.type === "timeZoneName");
    return SecondsOf(named?.value ?? "") ?? 0;
  };
}

/** The instant between two an offset changes at, to the second. */
function ChangeBetween(
  offsetAt: (ms: number) => number,
  before: number,
  after: number,
): number {
  const known = offsetAt(before);
  let low = before;
  let high = after;
  while (high - low > MS_PER_SECOND) {
    const middle =
      low + Math.floor((high - low) / MS_PER_SECOND / 2) * MS_PER_SECOND;
    if (offsetAt(middle) === known) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return high;
}

function ShiftsOf(zone: string): readonly Shift[] {
  const offsetAt = Offsets(zone);
  const start = Date.UTC(FIRST_YEAR, 0, 1);
  const end = Date.UTC(LAST_YEAR, 0, 1);
  const shifts: Shift[] = [{ from: start, seconds: offsetAt(start) }];
  for (let ms = start; ms < end; ms += STEP_MS) {
    const next = ms + STEP_MS;
    const seconds = offsetAt(next);
    if (seconds !== shifts[shifts.length - 1].seconds) {
      shifts.push({ from: ChangeBetween(offsetAt, ms, next), seconds });
    }
  }
  return shifts;
}

/** The shifts of the zones a process was asked for, each looked for once. */
const known = new Map<string, readonly Shift[]>();

/** The offset an instant has, by halving the shifts until few are left. */
function OffsetAmong(moment: Sql, shifts: readonly Shift[]): Sql {
  if (shifts.length === 1) {
    return int(shifts[0].seconds);
  }
  const size = Math.max(1, Math.ceil(shifts.length / BRANCHES));
  const groups = Array.from(
    { length: Math.ceil(shifts.length / size) },
    (_, index) => shifts.slice(index * size, (index + 1) * size),
  );
  const branches = groups.slice(0, -1).map((group, index) => {
    const until = new Date(groups[index + 1][0].from).toISOString();
    return sql`WHEN ${moment} < ${lit(until.slice(0, -1))} THEN ${OffsetAmong(moment, group)}`;
  });
  const last = OffsetAmong(moment, groups[groups.length - 1]);
  return sql`CASE ${join(branches, sql` `)} ELSE ${last} END`;
}

/**
 * Reads the wall clock of a zone at an instant. SQL Server knows zones by the names Windows gives
 * them, so the offsets of an IANA zone are the ones JavaScript knows, written into the statement.
 */
export function Local(
  moment: Sql,
  zone: string,
  read: (local: Sql) => Sql,
): Sql {
  const fixed = SecondsOf(zone);
  if (fixed !== undefined && zone !== "") {
    return read(sql`DATEADD(second, ${int(fixed)}, ${moment})`);
  }
  const shifts = known.get(zone) ?? ShiftsOf(zone);
  known.set(zone, shifts);
  const held = sql`z.[value]`;
  const local = sql`DATEADD(second, ${OffsetAmong(held, shifts)}, ${held})`;
  return sql`(SELECT ${read(local)} FROM (SELECT ${moment} AS [value]) AS z)`;
}
