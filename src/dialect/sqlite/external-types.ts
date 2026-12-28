import type {
  CatalogColumn,
  ColumnReading,
  Conversion,
  ExternalTypeSyntax,
  NativeFamily,
} from "../external";
import { type Sql, int, join, sql, stored } from "../../statement";
import {
  BOOL,
  FLOAT,
  OPAQUE,
  type SqlType,
  TEXT,
  TIMESTAMP,
} from "../../implementations/database/types";
import { IsoText } from "./sql-time";

/** The families a declared type falls in. SQLite has no enum, set or array. */
type SqliteFamily = Exclude<
  NativeFamily,
  "enum" | "set" | "array" | "float" | "timestamp"
>;

/**
 * A declared type by the words in it, the first that fits. SQLite takes any name for a type and
 * stores a value of another type beside it all the same, unless the table is `STRICT`.
 */
const FAMILIES: readonly (readonly [RegExp, SqliteFamily])[] = [
  [/bool/, "bool"],
  [/json/, "json"],
  [/datetime|timestamp/, "datetime"],
  [/^date\b/, "date"],
  [/^$|^time\b|uuid|guid/, "rendered"],
  [/big ?int|int(?:8|64)/, "bigint"],
  [/int/, "int"],
  [/char|clob|text/, "text"],
  [/real|floa|doub/, "double"],
  [/dec|num/, "decimal"],
];

const BINARY = /blob|binary/;

function FamilyOf({ dataType }: CatalogColumn): SqliteFamily | undefined {
  return FAMILIES.find(([pattern]) => pattern.test(dataType))?.[1];
}

type Value = (value: Sql) => Sql;

const Bare: Value = (value) => value;
const AsText: Value = (value) => sql`CAST(${value} AS TEXT)`;
const AsReal: Value = (value) => sql`CAST(${value} AS REAL)`;
const AsFlag: Value = (value) => sql`(${value} <> 0)`;
/** Text that spells a number, which the column's affinity turns into one, and nothing where it does not. */
const NumericText: Conversion = (other) =>
  sql`(CASE WHEN ajs_number(${other}) IS NOT NULL THEN ${other} END)`;

const AsJson: Value = (value) =>
  sql`(CASE WHEN json_valid(${value}) THEN json(${value}) END)`;

const AsPlainJson: Value = (value) => sql`ajs_plain(${value})`;

/** An instant as most programs write one into SQLite, in UTC: SQLite's own form, and to the millisecond. */
const AsWritten: Value = (value) =>
  sql`replace(rtrim(${IsoText(value)}, 'Z'), 'T', ' ')`;
const AsWrittenDay: Value = (value) => sql`substr(${IsoText(value)}, 1, 10)`;

/** The largest number of seconds since 1970 an integer is read as; above it, it counts milliseconds. */
const LATEST_SECONDS = sql`100000000000`;
const MS_PER_SECOND = sql`1000`;

/** Text as ISO 8601 in UTC, or a number of seconds or of milliseconds since 1970. */
const AsInstant: Value = (value) =>
  sql`(CASE typeof(${value}) WHEN 'text' THEN ajs_instant(${value}) WHEN 'integer' THEN CASE WHEN abs(${value}) < ${LATEST_SECONDS} THEN ${value} * ${MS_PER_SECOND} ELSE ${value} END WHEN 'real' THEN CAST(${value} * ${MS_PER_SECOND} AS INTEGER) END)`;

/** How a column of one family is read as one declared kind, compared and written. */
interface Reading {
  readonly value: Value;
  readonly lossy?: string;
  /** Absent where a comparison reads the column through `value`. */
  readonly conversion?: Conversion;
  readonly writing?: Value;
  /** What two values that read alike share, where reading them alike is not to be the same value. */
  readonly identity?: Value;
}

const LOSSY_INTEGER =
  "an integer beyond 2^53 loses precision as a number; declare it string to read it exactly";
const LOSSY_INSTANT =
  "SQLite has no type for an instant: text is read as ISO 8601 in UTC, and a number as seconds or milliseconds since 1970";

const TEXT_READING: Reading = {
  value: Bare,
  conversion: Bare,
  writing: Bare,
};

/** A column that is no text, read as its text. */
const RENDERED: Reading = { value: AsText, writing: Bare };

/** A number read as its exact digits, and compared and sorted as a number. */
const DIGITS: Reading = { ...RENDERED, conversion: NumericText };

const JSON_READING: Reading = {
  value: AsJson,
  writing: AsPlainJson,
  identity: (value) => sql`ajs_canonical(${value})`,
};

const READINGS: Record<
  SqlType["kind"],
  Partial<Record<SqliteFamily, Reading>>
> = {
  text: {
    text: TEXT_READING,
    rendered: { ...TEXT_READING, value: AsText },
    int: DIGITS,
    bigint: DIGITS,
    decimal: DIGITS,
  },
  float: {
    int: { value: AsReal, conversion: Bare, writing: Bare },
    bigint: {
      value: AsReal,
      lossy: LOSSY_INTEGER,
      conversion: Bare,
      writing: Bare,
    },
    decimal: { value: AsReal, conversion: Bare, writing: Bare },
    double: { value: AsReal, conversion: Bare, writing: Bare },
  },
  bool: {
    bool: { value: AsFlag, writing: Bare },
    int: { value: AsFlag, writing: Bare },
    bigint: { value: AsFlag, writing: Bare },
  },
  timestamp: {
    datetime: { value: AsInstant, lossy: LOSSY_INSTANT, writing: AsWritten },
    date: { value: AsInstant, lossy: LOSSY_INSTANT, writing: AsWrittenDay },
  },
  json: { json: JSON_READING },
  array: { json: JSON_READING },
};

/**
 * A column with no declared type, as a view's is over an expression: it holds any value, so it is
 * read as what the field is declared, where the value is one.
 */
const UNTYPED: typeof READINGS = {
  text: { rendered: RENDERED },
  float: {
    rendered: {
      value: (value) =>
        sql`(CASE WHEN typeof(${value}) IN ('integer', 'real') THEN CAST(${value} AS REAL) END)`,
      writing: Bare,
    },
  },
  bool: { rendered: { value: AsFlag, writing: Bare } },
  timestamp: {
    rendered: { value: AsInstant, lossy: LOSSY_INSTANT, writing: AsWritten },
  },
  json: { rendered: JSON_READING },
  array: { rendered: JSON_READING },
};

const PROPOSED: Record<SqliteFamily, SqlType> = {
  text: TEXT,
  rendered: TEXT,
  bigint: FLOAT,
  int: FLOAT,
  decimal: FLOAT,
  double: FLOAT,
  bool: BOOL,
  datetime: TIMESTAMP,
  date: TIMESTAMP,
  json: OPAQUE,
};

/** The families an aggregate reads directly: whole numbers, whose own `sum` is exact. */
const NUMERIC_FAMILIES: readonly SqliteFamily[] = ["int", "bigint"];

function Described(
  kind: SqlType,
  family: SqliteFamily,
  column: CatalogColumn,
  reading: Reading,
): ColumnReading {
  const { defaultExpression } = column;
  const same = reading.identity ?? Bare;
  const initial =
    defaultExpression === null
      ? undefined
      : sql`(${stored(defaultExpression)})`;
  return {
    family,
    value: reading.value,
    unchanged: (before, incoming) =>
      sql`(${same(before)} IS ${same(incoming)})`,
    lossy: reading.lossy,
    conversion: reading.conversion,
    exact:
      kind.kind === "float" && NUMERIC_FAMILIES.includes(family)
        ? Bare
        : undefined,
    writing: column.generated ? undefined : reading.writing,
    initial,
    defaultRead: initial && (() => reading.value(initial)),
    readOnly: column.generated ? "a generated column" : undefined,
  };
}

function ReadingOf(
  kind: SqlType,
  column: CatalogColumn,
): ColumnReading | undefined {
  const family = FamilyOf(column);
  const readings = column.dataType === "" ? UNTYPED : READINGS;
  const reading = family && readings[kind.kind][family];
  return family && reading && Described(kind, family, column, reading);
}

/** A key column as the text `_id` is built from. An index serves the text where the column's affinity turns it back. */
const KEY_READING: Reading = {
  value: AsText,
  conversion: Bare,
  writing: Bare,
};

const NUMERIC_KEYS: readonly SqliteFamily[] = [
  "bool",
  "int",
  "bigint",
  "decimal",
];

const NO_KEY: readonly SqliteFamily[] = ["double", "json"];

function KeyReading(column: CatalogColumn): ColumnReading | undefined {
  const family = FamilyOf(column);
  if (!family || NO_KEY.includes(family)) {
    return undefined;
  }
  const reading = NUMERIC_KEYS.includes(family) ? DIGITS : KEY_READING;
  return Described(TEXT, family, column, reading);
}

/** The parts of a composite `_id`, only from a list of exactly the key's width. */
function IdParts(id: Sql, width: number): Sql[] {
  const list = sql`(CASE WHEN json_valid(${id}) THEN CASE WHEN json_type(${id}) = 'array' THEN CASE WHEN json_array_length(${id}) = ${int(width)} THEN ${id} END END END)`;
  return Array.from(
    { length: width },
    (_, position) => sql`(${list} ->> ${int(position)})`,
  );
}

export const EXTERNAL_TYPES: ExternalTypeSyntax = {
  family: FamilyOf,
  reading: ReadingOf,
  keyReading: KeyReading,
  proposed: (column) => {
    const family = FamilyOf(column);
    return family && PROPOSED[family];
  },
  binary: ({ dataType }) => BINARY.test(dataType),
  asRead: (_kind, value) => value,
  compositeId: (parts) => {
    const texts = parts.map((part) => sql`json_quote(${part})`);
    return sql`('[' || ${join(texts, sql` || ', ' || `)} || ']')`;
  },
  idParts: IdParts,
};
