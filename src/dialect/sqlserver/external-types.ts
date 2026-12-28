import type {
  CatalogColumn,
  ColumnReading,
  Conversion,
  ExternalTypeSyntax,
  NativeFamily,
} from "../external";
import {
  HoldsSubselect,
  type Sql,
  join,
  lit,
  sql,
  stored,
} from "../../statement";
import {
  BOOL,
  FLOAT,
  OPAQUE,
  type SqlType,
  TEXT,
  TIMESTAMP,
} from "../../implementations/database/types";
import {
  Always,
  AsJson,
  Bare,
  DecimalAsText,
  DecimalNumber,
  DecimalText,
  FlagText,
  type ForColumn,
  GuidAsText,
  GuidText,
  InstantAsText,
  InstantConversion,
  InstantOf,
  InstantText,
  IntegerNumber,
  IntegerText,
  LengthOf,
  MoneyAsDecimal,
  Made,
  NumberAsText,
  READ_FRACTION_DIGITS,
  RealNumber,
  Takes,
  TakesSpelling,
  TakesText,
  TakesWhole,
  TextIn,
  TextOf,
  TypeOf,
  UNCOMPARED,
  type Value,
  WrittenDecimal,
  WrittenInstant,
} from "./external-conversions";
import { AsFloat, WithHeld } from "./held-row";
import { SameDocument } from "./same-document";
import { Quoted } from "./sql-json-read";
import { BINARY } from "./text";

/** The families SQL Server has, which has no enum, set or array. */
type SqlServerFamily = Exclude<NativeFamily, "enum" | "set" | "array">;

const FAMILY_BY_TYPE: ReadonlyMap<string, SqlServerFamily> = new Map<
  string,
  SqlServerFamily
>([
  ["char", "text"],
  ["varchar", "text"],
  ["nchar", "text"],
  ["nvarchar", "text"],
  ["text", "text"],
  ["ntext", "text"],
  ["uniqueidentifier", "rendered"],
  ["time", "rendered"],
  ["xml", "rendered"],
  ["tinyint", "int"],
  ["smallint", "int"],
  ["int", "int"],
  ["bigint", "bigint"],
  ["decimal", "decimal"],
  ["numeric", "decimal"],
  ["money", "decimal"],
  ["smallmoney", "decimal"],
  ["real", "float"],
  ["float", "double"],
  ["bit", "bool"],
  ["date", "date"],
  ["datetime", "datetime"],
  ["smalldatetime", "datetime"],
  ["datetime2", "datetime"],
  ["datetimeoffset", "timestamp"],
  ["json", "json"],
]);

const BINARY_TYPES: ReadonlySet<string> = new Set([
  "binary",
  "varbinary",
  "image",
  "timestamp",
]);

/** How a column of one family is read as one declared kind, compared and written. */
interface Reading {
  readonly value: ForColumn<Value>;
  readonly lossy?: ForColumn<string | undefined>;
  /** Absent where a comparison reads the column through `value`. */
  readonly conversion?: ForColumn<Conversion | undefined>;
  readonly writing: ForColumn<Value>;
  readonly valid?: ForColumn<Value | undefined>;
}

/** A column that is no text and is read as its text, which a write converts back. */
function Rendered(
  value: ForColumn<Value>,
  conversion: ForColumn<Conversion>,
): Reading {
  return {
    value,
    conversion,
    writing: (column) => {
      const type = TypeOf(column);
      return (text) => sql`CAST(${text} AS ${type})`;
    },
    valid: TakesSpelling(conversion),
  };
}

const TEXT_READING: Reading = {
  value: TextOf,
  conversion: TextIn,
  writing: Always(Bare),
  valid: TakesText,
};

const XML_READING: Reading = {
  value: Always<Value>(
    (value) => sql`(CONVERT(nvarchar(max), ${value}) ${BINARY})`,
  ),
  writing: Always<Value>((value) => sql`CAST(${value} AS xml)`),
  valid: Always<Value>((value) => Made(sql`TRY_CAST(${value} AS xml)`)),
};

const RENDERED: ReadonlyMap<string, Reading> = new Map([
  ["uniqueidentifier", Rendered(Always(GuidAsText), Always(GuidText))],
  ["time", Rendered(Always(NumberAsText), InstantText)],
  ["xml", XML_READING],
]);

const LOSSY_BIGINT =
  "a bigint beyond 2^53 loses precision as a number; declare it string to read it exactly";
const LOSSY_DECIMAL =
  "a decimal loses precision as a number; declare it string to read it exactly";
const LOSSY_REAL =
  "a real widened to a number is not the decimal it was written as";
const NAIVE = "SQL Server keeps no time zone with it, and it is read as UTC";
const TRUNCATED = "microseconds are truncated to milliseconds";
const LOSSY_JSON =
  "a list or an object compares by its text, so by the order of its keys and its spaces too";

const InstantLoss: ForColumn<string | undefined> = (column) => {
  const losses = [
    ...(column.dataType === "datetimeoffset" ? [] : [NAIVE]),
    ...((LengthOf(column) ?? 0) > READ_FRACTION_DIGITS ? [TRUNCATED] : []),
  ];
  return losses.length === 0 ? undefined : losses.join("; ");
};

const INSTANT_READING: Reading = {
  value: InstantOf,
  lossy: InstantLoss,
  conversion: InstantConversion,
  writing: WrittenInstant,
  valid: Takes,
};

const JSON_READING: Reading = {
  value: Always(AsJson),
  lossy: Always(LOSSY_JSON),
  writing: Always(Bare),
};

const WHOLE_READING: Reading = {
  value: Always(AsFloat),
  conversion: Always(IntegerNumber),
  writing: Always<Value>((value) => sql`CAST(${value} AS bigint)`),
  valid: TakesWhole,
};

const INTEGER_TEXT = Rendered(Always(NumberAsText), IntegerText);
const DECIMAL_TEXT = Rendered(DecimalAsText, DecimalText);

/**
 * Every pairing of a declared kind with a family that registration accepts. A pairing absent here is
 * refused, and one with a `lossy` reason is accepted with that reason as its warning. A list is a
 * JSON column, read and written as JSON.
 */
const READINGS: Record<
  SqlType["kind"],
  Partial<Record<SqlServerFamily, Reading>>
> = {
  text: {
    text: TEXT_READING,
    int: INTEGER_TEXT,
    bigint: INTEGER_TEXT,
    decimal: DECIMAL_TEXT,
  },
  float: {
    int: WHOLE_READING,
    bigint: { ...WHOLE_READING, lossy: Always(LOSSY_BIGINT) },
    decimal: {
      value: Always(AsFloat),
      lossy: Always(LOSSY_DECIMAL),
      conversion: DecimalNumber,
      writing: WrittenDecimal,
      valid: Takes,
    },
    float: {
      value: Always(AsFloat),
      lossy: Always(LOSSY_REAL),
      conversion: Always(RealNumber),
      writing: Always<Value>((value) => sql`CAST(${value} AS real)`),
      valid: Takes,
    },
    double: {
      value: Always(Bare),
      conversion: Always<Conversion>(Bare),
      writing: Always(Bare),
    },
  },
  bool: {
    bool: {
      value: Always(Bare),
      conversion: Always<Conversion>(Bare),
      writing: Always(Bare),
    },
  },
  timestamp: {
    datetime: INSTANT_READING,
    timestamp: INSTANT_READING,
    date: { ...INSTANT_READING, lossy: undefined },
  },
  json: { json: JSON_READING },
  array: { json: JSON_READING },
};

/**
 * The families a key column may have, each read as the text `_id` is built from. A `float`, a
 * document and an `xml` are no identity.
 */
const INSTANT_TEXT = Rendered(InstantAsText, InstantText);
const KEY_READINGS: Partial<Record<SqlServerFamily, Reading>> = {
  ...READINGS.text,
  bool: Rendered(Always(NumberAsText), FlagText),
  date: INSTANT_TEXT,
  datetime: INSTANT_TEXT,
  timestamp: INSTANT_TEXT,
};

const PROPOSED: Record<SqlServerFamily, SqlType> = {
  text: TEXT,
  rendered: TEXT,
  int: FLOAT,
  bigint: FLOAT,
  decimal: FLOAT,
  float: FLOAT,
  double: FLOAT,
  bool: BOOL,
  date: TIMESTAMP,
  datetime: TIMESTAMP,
  timestamp: TIMESTAMP,
  json: OPAQUE,
};

function FamilyOf({ dataType }: CatalogColumn): SqlServerFamily | undefined {
  return FAMILY_BY_TYPE.get(dataType);
}

/**
 * The server adds decimals up exactly. Whole numbers add up in their own type, which soon overflows,
 * and `money` in its own too, whose average has four decimals only, so it is read as a decimal.
 */
const EXACT_READINGS: ReadonlyMap<string, Value> = new Map([
  ["decimal", Bare],
  ["numeric", Bare],
  ["money", MoneyAsDecimal],
  ["smallmoney", MoneyAsDecimal],
]);

function ReadOnlyReason({
  generated,
  identity,
}: CatalogColumn): string | undefined {
  if (generated) {
    return "a generated column";
  }
  return identity === "always" ? "an identity column" : undefined;
}

/** NULL equal to NULL, two texts equal only with the same spaces at their end, and two documents by value. */
function UnchangedOf(
  kind: SqlType,
  family: SqlServerFamily,
): ColumnReading["unchanged"] {
  if (family === "json") {
    return SameDocument;
  }
  return kind.kind === "text"
    ? (before, incoming) =>
        sql`EXISTS (SELECT ${before}, DATALENGTH(${before}) INTERSECT SELECT ${incoming}, DATALENGTH(${incoming}))`
    : (before, incoming) =>
        sql`EXISTS (SELECT ${before} INTERSECT SELECT ${incoming})`;
}

/**
 * A conversion that keeps an index serving a comparison with a value a query of its own answers,
 * such as one read from a document. The optimizer runs that query for each row of the column's
 * table, and so scans the table, unless an aggregate answers it: one row always comes out of that.
 */
function Held(
  conversion: Conversion | undefined,
  kind: SqlType,
): Conversion | undefined {
  return (
    conversion &&
    ((other, operator) =>
      HoldsSubselect(other)
        ? WithHeld(other, kind, (value) => conversion(value, operator))
        : conversion(other, operator))
  );
}

/** `NEWSEQUENTIALID` is refused outside a `DEFAULT`, and `NEXT VALUE FOR` in a `WHERE`. */
const SEQUENCE_DEFAULT = /next value for|newsequentialid/i;

/**
 * The default brought into the column's type, so that a decimal default is rounded to its scale.
 * `json` also names an `nvarchar` column that a check holds to JSON, which no `CAST` takes.
 */
function DefaultRead(
  column: CatalogColumn,
  read: Value,
): ColumnReading["defaultRead"] {
  const { defaultExpression, native } = column;
  if (defaultExpression === null || SEQUENCE_DEFAULT.test(defaultExpression)) {
    return undefined;
  }
  const type = native === "json" ? sql`nvarchar(max)` : TypeOf(column);
  const held = read(sql`CAST(${stored(defaultExpression)} AS ${type})`);
  return () => held;
}

function Described(
  kind: SqlType,
  family: SqlServerFamily,
  column: CatalogColumn,
  reading: Reading,
): ColumnReading {
  const readOnly = ReadOnlyReason(column);
  return {
    family,
    value: reading.value(column),
    unchanged: UnchangedOf(kind, family),
    defaultRead: DefaultRead(column, reading.value(column)),
    lossy: reading.lossy?.(column),
    conversion: Held(reading.conversion?.(column), kind),
    exact:
      kind.kind === "float" ? EXACT_READINGS.get(column.dataType) : undefined,
    writing: readOnly ? undefined : reading.writing(column),
    readOnly,
    valid: reading.valid?.(column),
  };
}

function RenderedReading({ dataType }: CatalogColumn): Reading | undefined {
  return RENDERED.get(dataType);
}

function ReadingOf(
  kind: SqlType,
  column: CatalogColumn,
): ColumnReading | undefined {
  const family = FamilyOf(column);
  const reading =
    family === "rendered"
      ? kind.kind === "text" && RenderedReading(column)
      : family && READINGS[kind.kind][family];
  return family && reading
    ? Described(kind, family, column, reading)
    : undefined;
}

function KeyReading(column: CatalogColumn): ColumnReading | undefined {
  const family = FamilyOf(column);
  if (!family || UNCOMPARED.has(column.dataType)) {
    return undefined;
  }
  const reading =
    family === "rendered" ? RenderedReading(column) : KEY_READINGS[family];
  return reading && Described(TEXT, family, column, reading);
}

/**
 * The parts of a composite `_id`, only from a list of exactly the key's width: nothing is at the
 * place after the last part, and an element added to the list lands there. They are no subselects,
 * which the server would not seek an index by.
 */
function IdParts(id: Sql, width: number): Sql[] {
  const list = sql`CASE WHEN ISJSON(${id}) = 1 AND LEFT(${id}, 1) = N'[' THEN ${id} END`;
  const next = lit(`$[${width}]`);
  const longer = sql`JSON_MODIFY(${list}, N'append $', N'.')`;
  const exact = sql`JSON_VALUE(${list}, ${next}) IS NULL AND JSON_VALUE(${longer}, ${next}) = N'.'`;
  return Array.from(
    { length: width },
    (_, position) =>
      sql`(CASE WHEN ${exact} THEN JSON_VALUE(${list}, ${lit(`$[${position}]`)}) ${BINARY} END)`,
  );
}

/** How the module reads, compares and writes the columns of tables it does not own. */
export const EXTERNAL_TYPES: ExternalTypeSyntax = {
  family: FamilyOf,
  reading: ReadingOf,
  keyReading: KeyReading,
  proposed: (column) => {
    const family = FamilyOf(column);
    return family && PROPOSED[family];
  },
  binary: ({ dataType }) => BINARY_TYPES.has(dataType),
  asRead: (_kind, value) => value,
  compositeId: (parts) =>
    sql`(N'[' + ${join(parts.map(Quoted), sql` + N', ' + `)} + N']')`,
  idParts: IdParts,
};
