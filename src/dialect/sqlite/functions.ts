import { crc32 } from "node:zlib";

import type { TimePart } from "../sql-time-types";
import type { ConstantJson } from "../sql-types";
import {
  IsDocument,
  IsNumber,
  IsString,
} from "../../implementations/database/guards";

/** What a registered function takes and answers: every value SQLite hands it but a blob. */
export type FunctionValue = string | number | null;

/** A function the driver registers on each connection, for what SQLite's own functions do not do. */
export interface RegisteredFunction {
  readonly name: string;
  readonly arity: number;
  /** Runs only where no argument is SQL NULL, which answers SQL NULL. */
  readonly run: (...values: Exclude<FunctionValue, null>[]) => FunctionValue;
}

const MS_PER_SECOND = 1000;
const MS_PER_DAY = 86_400_000;
const DAYS_PER_WEEK = 7;
/** Patterns a process keeps compiled, which a statement asks for again on each row. */
const MAX_PATTERNS = 256;

const NUMERIC_TEXT = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*$/;

/** An ISO 8601 date, or a date and a time with or without its offset. */
const ISO_INSTANT =
  /^(?<year>[+-]?\d{4,6})-(?<month>\d\d)-(?<day>\d\d)(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?<offset>Z|[+-]\d\d(?::?\d\d)?)?)?$/;

/** The one text equal JSON values share: keys sorted, however deep, and numbers as JavaScript writes them. */
function Canonical(json: string): string {
  return JSON.stringify(JSON.parse(json), (_key, value: ConstantJson) =>
    IsDocument(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([left], [right]) =>
            left < right ? -1 : 1,
          ),
        )
      : value,
  );
}

/** The text JavaScript writes for the same JSON value, a whole number without its `.0`. */
function Plain(json: string): string {
  return JSON.stringify(JSON.parse(json));
}

/** Two objects as one, the right's members winning; nothing where either is not an object. */
function Merged(left: string, right: string): string | null {
  const onto: unknown = JSON.parse(left);
  const from: unknown = JSON.parse(right);
  return IsDocument(onto) && IsDocument(from)
    ? JSON.stringify({ ...onto, ...from })
    : null;
}

/** A list followed by the elements of another, or by a single value. */
function Concatenated(left: string, right: string): string {
  const sides: unknown[] = [JSON.parse(left), JSON.parse(right)];
  return JSON.stringify(sides.flat());
}

function Split(text: string, separator: string, limit: number): string {
  return JSON.stringify(
    limit < 0 ? text.split(separator) : text.split(separator, limit),
  );
}

const patterns = new Map<string, RegExp>();

/** The flags a pattern may open with on every engine, as `(?i)` does to ignore case. */
const LEADING_FLAGS = /^\(\?([ims]+)\)/;

function Compiled(pattern: string): RegExp {
  const known = patterns.get(pattern);
  if (known) {
    return known;
  }
  if (patterns.size >= MAX_PATTERNS) {
    patterns.clear();
  }
  const [opening = "", flags = ""] = LEADING_FLAGS.exec(pattern) ?? [];
  const compiled = new RegExp(pattern.slice(opening.length), flags);
  patterns.set(pattern, compiled);
  return compiled;
}

/** The last day of a month, whose number runs from 1. */
function LastDay(year: number, month: number): number {
  const next = new Date(0);
  next.setUTCFullYear(year, month, 0);
  return next.getUTCDate();
}

/** Nothing for a day its month does not have, which `Date.parse` reads as a day of the next one. */
function InstantOf(text: string): number | null {
  const read = ISO_INSTANT.exec(text)?.groups;
  if (
    !read ||
    Number(read.day) > LastDay(Number(read.year), Number(read.month))
  ) {
    return null;
  }
  const isZoned = read.offset !== undefined || !text.includes(":");
  const ms = Date.parse(isZoned ? text : `${text}Z`);
  return Number.isNaN(ms) ? null : ms;
}

const zones = new Map<string, Intl.DateTimeFormat>();

function ZoneFormat(zone: string): Intl.DateTimeFormat {
  const known = zones.get(zone);
  if (known) {
    return known;
  }
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    timeZoneName: "longOffset",
  });
  zones.set(zone, format);
  return format;
}

const OFFSET = /GMT(?:([+-])(\d\d):(\d\d)(?::(\d\d))?)?$/;

/** How far a zone's wall clock stands from UTC at an instant, in milliseconds. */
function OffsetMs(ms: number, zone: string): number {
  const [, sign, hours, minutes, seconds] =
    OFFSET.exec(ZoneFormat(zone).format(ms)) ?? [];
  if (sign === undefined) {
    return 0;
  }
  const total =
    (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds ?? 0)) *
    MS_PER_SECOND;
  return sign === "-" ? -total : total;
}

const BOOLEANS: ReadonlyMap<string, number> = new Map([
  ["true", 1],
  ["1", 1],
  ["false", 0],
  ["0", 0],
]);

/** A value of a stored column as its text, a flag and an instant as they read rather than as they are stored. */
function TextOf(value: string | number, columnType: string): string {
  switch (columnType) {
    case "boolean_int":
      return value === 0 ? "false" : "true";
    case "epoch_ms_int":
      return new Date(value).toISOString();
    default:
      return String(value);
  }
}

function IsJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function TimeOfDayMs(wall: Date): number {
  return ((wall.getTime() % MS_PER_DAY) + MS_PER_DAY) % MS_PER_DAY;
}

function DayOfYear(wall: Date): number {
  const first = new Date(wall);
  first.setUTCMonth(0, 1);
  return (wall.getTime() - first.getTime()) / MS_PER_DAY + 1;
}

/** Each reading off a wall clock, held as an instant whose UTC reading it is. */
const READINGS: Record<TimePart, (wall: Date) => number> = {
  year: (wall) => wall.getUTCFullYear(),
  month: (wall) => wall.getUTCMonth() + 1,
  day: (wall) => wall.getUTCDate(),
  weekday: (wall) => wall.getUTCDay() || DAYS_PER_WEEK,
  dayOfYear: DayOfYear,
  hour: (wall) => wall.getUTCHours(),
  minute: (wall) => wall.getUTCMinutes(),
  second: (wall) =>
    wall.getUTCSeconds() + wall.getUTCMilliseconds() / MS_PER_SECOND,
  timeOfDay: (wall) => TimeOfDayMs(wall) / MS_PER_SECOND,
};

const PARTS = new Map(Object.entries(READINGS));

function PartOf(ms: number, part: string, zone: string): number | null {
  return PARTS.get(part)?.(new Date(ms + OffsetMs(ms, zone))) ?? null;
}

/** Bitwise exclusive or of two signed 32-bit integers, which SQLite has no operator for. */
function Xor(left: number, right: number): number {
  return left ^ right;
}

/** What a text reads as in a column of a kind; nothing where it is no value of the kind. */
function Parsed(text: string, kind: string): FunctionValue {
  switch (kind) {
    case "text":
      return text;
    case "float":
      return NUMERIC_TEXT.test(text) ? Number(text) : null;
    case "bool":
      return BOOLEANS.get(text.toLowerCase()) ?? null;
    case "timestamp":
      return InstantOf(text);
    default:
      return IsJson(text) ? text : null;
  }
}

/** A stored value once its column is of another kind, or a refusal where that would lose it. */
function Retyped(
  value: Argument,
  columnType: string,
  kind: string,
): FunctionValue {
  const parsed = Parsed(TextOf(value, columnType), kind);
  if (parsed === null) {
    throw new Error(
      `a value stored as ${columnType} is no ${kind}, so its column cannot become one`,
    );
  }
  return parsed;
}

type Argument = Exclude<FunctionValue, null>;

/** The arguments as the types a function reads, or a refusal naming the function that got another. */
function Taking<T extends Argument[]>(
  name: string,
  types: { readonly [K in keyof T]: (value: Argument) => value is T[K] },
  run: (...values: T) => FunctionValue,
): RegisteredFunction {
  const holds = (values: Argument[]): values is T =>
    types.length === values.length &&
    types.every((is, position) => is(values[position]));
  return {
    name,
    arity: types.length,
    run: (...values) => {
      if (!holds(values)) {
        throw new Error(`${name} was given a value of a type it does not read`);
      }
      return run(...values);
    },
  };
}

function IsArgument(value: Argument): value is Argument {
  return IsString(value) || IsNumber(value);
}

/**
 * Every function the module's statements call that SQLite lacks. None is in an index, a trigger or a
 * generated column, so another program can still write the tables.
 */
export const FUNCTIONS: readonly RegisteredFunction[] = [
  Taking("ajs_canonical", [IsString], Canonical),
  Taking("ajs_plain", [IsString], Plain),
  Taking("ajs_merge", [IsString, IsString], Merged),
  Taking("ajs_concat", [IsString, IsString], Concatenated),
  Taking("ajs_split", [IsString, IsString, IsNumber], Split),
  Taking("ajs_matches", [IsString, IsString], (text, pattern) =>
    Compiled(pattern).test(text) ? 1 : 0,
  ),
  Taking("ajs_text", [IsArgument], String),
  Taking("ajs_upper", [IsString], (text) => text.toUpperCase()),
  Taking("ajs_lower", [IsString], (text) => text.toLowerCase()),
  Taking("ajs_hash", [IsArgument], (value) => crc32(String(value))),
  Taking("ajs_number", [IsString], (text) =>
    NUMERIC_TEXT.test(text) ? Number(text) : null,
  ),
  Taking("ajs_instant", [IsString], InstantOf),
  Taking("ajs_part", [IsNumber, IsString, IsString], PartOf),
  Taking("ajs_xor", [IsNumber, IsNumber], Xor),
  Taking("ajs_retype", [IsArgument, IsString, IsString], Retyped),
];
