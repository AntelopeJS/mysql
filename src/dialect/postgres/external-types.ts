import type {
  CatalogColumn,
  ColumnReading,
  Conversion,
  ExternalTypeSyntax,
  NativeFamily,
} from "../external";
import { type Sql, ident, int, join, lit, sql, stored } from "../../statement";
import {
  ArrayOf,
  BOOL,
  FLOAT,
  OPAQUE,
  type SqlType,
  TEXT,
  TIMESTAMP,
} from "../../implementations/database/types";
import { UnlessNullOver } from "./null-over-unread";
import { SPELLING } from "./spelling";

/** The types read alike here, finer than {@link NativeFamily}, which the shared code tells apart. */
type Family =
  | "text"
  | "citext"
  | "bpchar"
  | "uuid"
  | "enum"
  | "rendered"
  | "int"
  | "int8"
  | "numeric"
  | "float4"
  | "float8"
  | "bool"
  | "timestamptz"
  | "timestamp"
  | "date"
  | "jsonb"
  | "json";

const FAMILY_BY_TYPE: ReadonlyMap<string, Family> = new Map<string, Family>([
  ["text", "text"],
  ["varchar", "text"],
  ["name", "text"],
  ["citext", "citext"],
  ["bpchar", "bpchar"],
  ["uuid", "uuid"],
  ["inet", "rendered"],
  ["cidr", "rendered"],
  ["macaddr", "rendered"],
  ["macaddr8", "rendered"],
  ["time", "rendered"],
  ["timetz", "rendered"],
  ["int2", "int"],
  ["int4", "int"],
  ["int8", "int8"],
  ["numeric", "numeric"],
  ["float4", "float4"],
  ["float8", "float8"],
  ["bool", "bool"],
  ["timestamptz", "timestamptz"],
  ["timestamp", "timestamp"],
  ["date", "date"],
  ["jsonb", "jsonb"],
  ["json", "json"],
]);

const SHARED: Record<Family, NativeFamily> = {
  text: "text",
  citext: "text",
  bpchar: "text",
  uuid: "rendered",
  enum: "enum",
  rendered: "rendered",
  int: "int",
  int8: "bigint",
  numeric: "decimal",
  float4: "float",
  float8: "double",
  bool: "bool",
  timestamptz: "timestamp",
  timestamp: "datetime",
  date: "date",
  jsonb: "json",
  json: "json",
};

const BINARY_TYPE = "bytea";

type Value = (value: Sql) => Sql;
/** What a value goes through for one column, by the column's own type. */
type ForColumn<T> = (column: CatalogColumn) => T;

const Bare: Value = (value) => value;
const AsText: Value = (value) => sql`(${value})::text`;
const AsFloat: Value = (value) => sql`(${value})::double precision`;
const AsNumeric: Value = (value) => sql`(${value})::numeric`;
const AsReal: Value = (value) => sql`(${value})::real`;
const AsBigint: Value = (value) => sql`(${value})::bigint`;
const AsJson: Value = (value) => sql`(${value})::json`;
const AsJsonb: Value = (value) => sql`(${value})::jsonb`;
const AsInstant: Value = (value) => sql`(${value})::timestamptz`;
const NaiveAsUtc: Value = (value) => sql`(${value} AT TIME ZONE 'UTC')`;
const DayAsUtc: Value = (value) =>
  sql`((${value})::timestamp AT TIME ZONE 'UTC')`;
const InstantAsNaive: Value = (value) => NaiveAsUtc(AsInstant(value));
const InstantAsDay: Value = (value) => sql`(${InstantAsNaive(value)})::date`;

/** A column's own type by the name the catalog holds it under, which is what no `search_path` changes. */
function TypeParts(column: CatalogColumn): readonly string[] {
  return column.typeSchema === null
    ? [column.dataType]
    : [column.typeSchema, column.dataType];
}

/** A value cast to a column's own type, without the length or the precision the column adds to it. */
export function AsType(column: CatalogColumn, value: Sql): Sql {
  return sql`(${value})::${join(TypeParts(column).map(ident), sql`.`)}`;
}

/**
 * A text value read as the column's type where it is valid input for it, and NULL where it is not, so
 * an invalid uuid or an unknown enum label matches nothing instead of failing the statement.
 *
 * The cast sits outside the `CASE`: under a custom plan the bound value is a constant, and the
 * planner folds an immutable cast inside a `THEN` arm before it evaluates the condition, which then
 * raises on that value.
 */
const Guarded: ForColumn<Conversion> = (column) => {
  const type = lit(
    TypeParts(column)
      .map((part) => SPELLING.identifier(part))
      .join("."),
  );
  return (other) =>
    AsType(
      column,
      sql`CASE WHEN pg_input_is_valid(${other}, ${type}) THEN ${other} END`,
    );
};

const BIGINT_LEAST = sql`(-9223372036854775808)`;
const BIGINT_MOST = sql`9223372036854775807`;
/** 2^63, one past the greatest bigint, which a `double precision` holds where it rounds that one up. */
const BIGINT_END = sql`9223372036854775808`;

/**
 * The rounding that keeps an integer ordered against a fractional number exact: `n > 5.5` is
 * `n > 5`, `n >= 5.5` is `n >= 6`. Equality takes none: it matches only a whole number.
 */
const ROUNDINGS: ReadonlyMap<string, Sql> = new Map([
  [">", sql`floor`],
  ["<=", sql`floor`],
  [">=", sql`ceil`],
  ["<", sql`ceil`],
]);

/**
 * A number compared with an integer column, as the `bigint` every integer type has a cross-type
 * operator with, so the column's index serves it. An ordering rounds toward the operator, and
 * equality keeps only a whole number in range; either way the cast cannot raise. An ordering against
 * a number past every bigint takes the last one on that side, which stands for that number itself.
 */
const IntegerNumber: Conversion = (other, operator) => {
  const rounding = ROUNDINGS.get(operator);
  return rounding
    ? sql`(CASE WHEN ${other} >= ${BIGINT_END} THEN ${BIGINT_MOST}::bigint WHEN ${other} < ${BIGINT_LEAST} THEN ${BIGINT_LEAST}::bigint ELSE (${rounding}(${other}))::bigint END)`
    : sql`(CASE WHEN ${other} = trunc(${other}) AND ${other} >= ${BIGINT_LEAST} AND ${other} < ${BIGINT_END} THEN (${other})::bigint END)`;
};

/** `real` equality: the number as the `real` the column stores, since 0.1 is not. */
const RealNumber: Conversion = (other, operator) =>
  operator === "=" ? AsReal(other) : other;

/** Every digit that tells one double from the next, where a direct cast to `numeric` keeps 15. */
const ExactNumber: Conversion = (other) => AsNumeric(AsText(other));

/** Whether text is input the column takes, its length, precision or labels included. */
const TakesText: ForColumn<Value> = ({ native }) => {
  const type = lit(native);
  return (value) => sql`pg_input_is_valid(${value}, ${type})`;
};

const TakesNumber: ForColumn<Value> = (column) => {
  const takes = TakesText(column);
  return (value) => takes(AsText(value));
};

/** The first whole number past each integer type, whose negative is the least the type holds. */
const INTEGER_ENDS: ReadonlyMap<string, Sql> = new Map([
  ["int2", sql`32768`],
  ["int4", sql`2147483648`],
]);

const TakesWhole: ForColumn<Value> = ({ dataType }) => {
  const end = INTEGER_ENDS.get(dataType) ?? BIGINT_END;
  return (value) =>
    sql`(${value} = trunc(${value}) AND ${value} >= -${end} AND ${value} < ${end})`;
};

/** How a column of one family is read as one declared kind, compared and written. */
interface Reading {
  readonly value: Value;
  readonly lossy?: string;
  /** Absent where a comparison reads the column through `value`: `json` has no equality of its own. */
  readonly conversion?: ForColumn<Conversion>;
  /** Absent for a column no write assigns. */
  readonly writing?: ForColumn<Value>;
  /** Absent where the column takes every value of the kind. */
  readonly valid?: ForColumn<Value | undefined>;
  /** Whether the column holds a value that a read cannot answer. */
  readonly unread?: Value;
}

/** A type with no length or precision of its own takes any text, so there is nothing to ask. */
const TakesLength: ForColumn<Value | undefined> = (column) =>
  column.native === column.compared ? undefined : TakesText(column);

const Always =
  <T>(value: T): ForColumn<T> =>
  () =>
    value;

const Cast: ForColumn<Value> = (column) => (value) => AsType(column, value);

/** A column read as its text, which a write reaches only through an explicit cast. */
const RENDERED: Reading = {
  value: AsText,
  conversion: Guarded,
  writing: Cast,
  valid: TakesText,
};

/**
 * Text reaches `text`, `varchar(n)`, `char(n)` and `citext` bare, through the assignment cast that
 * keeps the column's own length and padding.
 */
const TEXT_READINGS: Partial<Record<Family, Reading>> = {
  text: {
    value: Bare,
    conversion: Always<Conversion>(Bare),
    writing: Always(Bare),
    valid: TakesLength,
  },
  citext: { value: Bare, conversion: Cast, writing: Always(Bare) },
  bpchar: {
    value: AsText,
    conversion: Cast,
    writing: Always(Bare),
    valid: TakesLength,
  },
  uuid: RENDERED,
  enum: RENDERED,
  rendered: RENDERED,
  int: RENDERED,
  int8: RENDERED,
  numeric: RENDERED,
};

const LOSSY_INT8 =
  "a bigint beyond 2^53 loses precision as a number; declare it string to read it exactly";
const LOSSY_NUMERIC =
  "a numeric loses precision as a number; declare it string to read it exactly";
const LOSSY_FLOAT4 =
  "a real widened to a number is not the decimal it was written as";
const MICROSECONDS = "microseconds are truncated to milliseconds";

const FLOAT_READINGS: Partial<Record<Family, Reading>> = {
  int: {
    value: AsFloat,
    conversion: Always(IntegerNumber),
    writing: Always(AsBigint),
    valid: TakesWhole,
  },
  int8: {
    value: AsFloat,
    lossy: LOSSY_INT8,
    conversion: Always(IntegerNumber),
    writing: Always(AsBigint),
    valid: TakesWhole,
  },
  numeric: {
    value: AsFloat,
    lossy: LOSSY_NUMERIC,
    conversion: Always(ExactNumber),
    writing: Always((value) => AsNumeric(AsText(value))),
    valid: TakesNumber,
  },
  float4: {
    value: AsFloat,
    lossy: LOSSY_FLOAT4,
    conversion: Always(RealNumber),
    writing: Always(AsReal),
  },
  float8: {
    value: Bare,
    conversion: Always<Conversion>(Bare),
    writing: Always(Bare),
  },
};

/** The first millisecond past the last one a JavaScript `Date` holds, in UTC. */
const PAST_DATES = lit("275760-09-13 00:00:00.001+00");

/** Whether an instant is past every `Date`, or before every one as `-infinity` is. */
const UnreadInstant: Value = (column) =>
  sql`(${column} >= ${PAST_DATES}::timestamptz OR ${column} = '-infinity')`;
const UnreadNaive: Value = (column) =>
  sql`(${column} >= ${PAST_DATES}::timestamp OR ${column} = '-infinity')`;

const TIMESTAMP_READINGS: Partial<Record<Family, Reading>> = {
  timestamptz: {
    value: Bare,
    lossy: MICROSECONDS,
    conversion: Always<Conversion>(Bare),
    writing: Always(Bare),
    unread: UnreadInstant,
  },
  timestamp: {
    value: NaiveAsUtc,
    lossy: `a timestamp without time zone is read as UTC; ${MICROSECONDS}`,
    conversion: Always<Conversion>(InstantAsNaive),
    writing: Always(InstantAsNaive),
    unread: UnreadNaive,
  },
  date: {
    value: DayAsUtc,
    conversion: Always<Conversion>(InstantAsNaive),
    writing: Always(InstantAsDay),
    unread: UnreadNaive,
  },
};

const JSON_READINGS: Partial<Record<Family, Reading>> = {
  jsonb: { value: Bare, writing: Always(Bare) },
  json: {
    value: AsJsonb,
    lossy:
      "json is read as jsonb: duplicate keys, key order and whitespace are not kept",
    writing: Always(AsJson),
  },
};

/**
 * Every pairing of a declared scalar kind with a family that registration accepts.
 *
 * The one owner of the type policy: a pairing absent here is refused, and a pairing with a `lossy`
 * reason is accepted with that reason as its warning. An array is read through {@link ArrayReading}.
 */
const READINGS: Record<
  Exclude<SqlType["kind"], "array">,
  Partial<Record<Family, Reading>>
> = {
  text: TEXT_READINGS,
  float: FLOAT_READINGS,
  bool: {
    bool: {
      value: Bare,
      conversion: Always<Conversion>(Bare),
      writing: Always(Bare),
    },
  },
  timestamp: TIMESTAMP_READINGS,
  json: JSON_READINGS,
};

/**
 * The families a key column may have, each read as the text `_id` is built from. A date or an instant
 * renders as ISO text under the `DateStyle` and `TimeZone` every connection pins, so its `_id` is
 * stable; a float or a json column is no identity and is not offered.
 */
const KEY_READINGS: Partial<Record<Family, Reading>> = {
  ...TEXT_READINGS,
  date: RENDERED,
  timestamptz: RENDERED,
  timestamp: RENDERED,
  bool: RENDERED,
};

/**
 * The element families an array of each kind is read from, through `to_jsonb`, which spells each
 * element as the JSON value of its type. An instant is absent: `to_jsonb` renders one under the
 * session's zone without an offset, which no reading of the element can repair.
 */
const ELEMENT_FAMILIES: Record<SqlType["kind"], readonly Family[]> = {
  text: ["text", "citext", "uuid"],
  float: ["int", "float8", "int8", "numeric", "float4"],
  bool: ["bool"],
  json: ["jsonb"],
  timestamp: [],
  array: [],
};

const PROPOSED: Record<Family, SqlType> = {
  text: TEXT,
  citext: TEXT,
  bpchar: TEXT,
  uuid: TEXT,
  enum: TEXT,
  rendered: TEXT,
  int: FLOAT,
  int8: FLOAT,
  numeric: FLOAT,
  float4: FLOAT,
  float8: FLOAT,
  bool: BOOL,
  timestamptz: TIMESTAMP,
  timestamp: TIMESTAMP,
  date: TIMESTAMP,
  jsonb: OPAQUE,
  json: OPAQUE,
};

/** The families an aggregate reads directly: exact types, whose own `sum` is exact. */
const NUMERIC_FAMILIES: readonly Family[] = ["int", "int8", "numeric"];

/** The family of a column that is no array, with an enum known by its labels rather than its name. */
function ScalarFamily(column: CatalogColumn): Family | undefined {
  if (column.element !== null) {
    return undefined;
  }
  return column.enumLabels === null
    ? FAMILY_BY_TYPE.get(column.dataType)
    : "enum";
}

function ElementFamily({ element }: CatalogColumn): Family | undefined {
  return element === null ? undefined : FAMILY_BY_TYPE.get(element);
}

/** A value at the millisecond precision a read answers an instant at. */
function AsRead(kind: SqlType, value: Sql): Sql {
  return kind.kind === "timestamp"
    ? sql`date_trunc('milliseconds', ${AsInstant(value)})`
    : value;
}

/** Text compared code point for code point, whatever a `citext` column or its collation equates. */
function Exact(value: Sql): Sql {
  return sql`(${value})::text COLLATE "C"`;
}

function UnchangedOf(kind: SqlType): ColumnReading["unchanged"] {
  const read: Value =
    kind.kind === "text" ? Exact : (value) => AsRead(kind, value);
  return (stored, incoming) =>
    sql`(${read(stored)} IS NOT DISTINCT FROM ${read(incoming)})`;
}

const SEQUENCE_DEFAULT = /\bnextval\(/;

/** The default brought into the column's type, so that a numeric default is rounded to its scale. */
function DefaultRead(
  column: CatalogColumn,
  read: Value,
): ColumnReading["defaultRead"] {
  const { defaultExpression, native } = column;
  if (defaultExpression === null || SEQUENCE_DEFAULT.test(defaultExpression)) {
    return undefined;
  }
  const held = read(
    sql`CAST(${stored(defaultExpression)} AS ${stored(native)})`,
  );
  return () => held;
}

function ReadOnlyReason(
  column: CatalogColumn,
  isWritten: boolean,
): string | undefined {
  if (column.generated) {
    return "a generated column";
  }
  if (column.identity === "always") {
    return "an identity column GENERATED ALWAYS";
  }
  return isWritten
    ? undefined
    : `a ${column.native} column, read-only in this version`;
}

function Described(
  kind: SqlType,
  family: Family,
  column: CatalogColumn,
  reading: Reading,
): ColumnReading {
  const readOnly = ReadOnlyReason(column, reading.writing !== undefined);
  const { unread } = reading;
  return {
    family: SHARED[family],
    value: reading.value,
    unchanged: UnchangedOf(kind),
    defaultRead: DefaultRead(column, reading.value),
    lossy: reading.lossy,
    conversion: reading.conversion?.(column),
    exact:
      kind.kind === "float" && NUMERIC_FAMILIES.includes(family)
        ? Bare
        : undefined,
    writing: readOnly === undefined ? reading.writing?.(column) : undefined,
    overwriting:
      unread &&
      ((held, written) =>
        UnlessNullOver(column.name, held, unread(held), written)),
    readOnly,
    valid: reading.valid?.(column),
  };
}

/** An array read as the JSON list of its elements, which no write assigns in this version. */
function ArrayReading(
  elem: SqlType,
  column: CatalogColumn,
): ColumnReading | undefined {
  const family = ElementFamily(column);
  if (!family || !ELEMENT_FAMILIES[elem.kind].includes(family)) {
    return undefined;
  }
  return {
    family: "array",
    value: (value) => sql`to_jsonb(${value})`,
    unchanged: UnchangedOf(ArrayOf(elem)),
    lossy: FLOAT_READINGS[family]?.lossy,
    readOnly: ReadOnlyReason(column, false),
  };
}

function ReadingOf(
  kind: SqlType,
  column: CatalogColumn,
): ColumnReading | undefined {
  if (kind.kind === "array") {
    return ArrayReading(kind.elem, column);
  }
  const family = ScalarFamily(column);
  const reading = family && READINGS[kind.kind][family];
  return reading && Described(kind, family, column, reading);
}

function KeyReading(column: CatalogColumn): ColumnReading | undefined {
  const family = ScalarFamily(column);
  const reading = family && KEY_READINGS[family];
  return reading && Described(TEXT, family, column, reading);
}

function Proposed(column: CatalogColumn): SqlType | undefined {
  const family = ElementFamily(column);
  if (family) {
    return ArrayOf(PROPOSED[family]);
  }
  const scalar = ScalarFamily(column);
  return scalar && PROPOSED[scalar];
}

/**
 * The parts of a composite `_id`, each as text, and only from an array of exactly the key's width.
 * The `CASE`s are nested rather than joined by `AND`, which SQL does not promise to evaluate in
 * order: `jsonb_array_length` raises on anything but an array.
 */
function IdParts(id: Sql, width: number): Sql[] {
  const document = sql`((CASE WHEN pg_input_is_valid(${id}, 'jsonb') THEN ${id} END)::jsonb)`;
  return Array.from({ length: width }, (_, position) => {
    const sized = sql`(CASE WHEN jsonb_array_length(${document}) = ${int(width)} THEN ${document} ->> ${int(position)} END)`;
    return sql`(CASE WHEN jsonb_typeof(${document}) = 'array' THEN ${sized} END)`;
  });
}

export const EXTERNAL_TYPES: ExternalTypeSyntax = {
  family: (column) => {
    if (column.element !== null) {
      return "array";
    }
    const family = ScalarFamily(column);
    return family && SHARED[family];
  },
  reading: ReadingOf,
  keyReading: KeyReading,
  proposed: Proposed,
  binary: ({ dataType }) => dataType === BINARY_TYPE,
  asRead: AsRead,
  compositeId: (parts) =>
    sql`(jsonb_build_array(${join(parts, sql`, `)}))::text`,
  idParts: IdParts,
};
