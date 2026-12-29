const OFFSET =
  /^(?:GMT|UTC)?(?:(?<sign>[+-])(?<hours>\d\d):?(?<minutes>\d\d)(?::(?<seconds>\d\d))?)?$/;

/** The seconds an offset such as `+02:00` or `GMT-00:09:21` stands for; undefined for any other text. */
export function SecondsOf(offset: string): number | undefined {
  const parts = OFFSET.exec(offset)?.groups;
  if (!parts) {
    return undefined;
  }
  const { sign, hours = "0", minutes = "0", seconds = "0" } = parts;
  const total = (Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds);
  return sign === "-" ? -total : total;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function FormatOf(zone: string): Intl.DateTimeFormat {
  const known = formats.get(zone);
  if (known) {
    return known;
  }
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "longOffset",
  });
  formats.set(zone, format);
  return format;
}

/** How far a zone's wall clock stands from UTC at an instant, in seconds. */
export function OffsetAt(zone: string, ms: number): number {
  const named = FormatOf(zone)
    .formatToParts(ms)
    .find((part) => part.type === "timeZoneName");
  return SecondsOf(named?.value ?? "") ?? 0;
}
