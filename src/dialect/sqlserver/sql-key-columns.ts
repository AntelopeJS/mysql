import type { JsonKind, KeyColumnSyntax } from "../sql-types";
import type { KeyColumn } from "../../implementations/database/paths";
import { type Sql, lit, sql } from "../../statement";
import { KeyColumnName } from "./names";
import { Respelled } from "./spelled-keys";
import { As, Guarded, PathTo, ReadOf } from "./sql-json-read";
import { BINARY } from "./text";

/** The most bytes the key of an index that is not clustered spans. */
const KEY_BUDGET_BYTES = 1700;

/** Every character of `nvarchar` takes two bytes, and one past the first 65,536 counts as two characters. */
const BYTES_PER_CHAR = 2;

/** The order {@link SortKey} sorts the kinds in. */
const RANKS: Readonly<Record<JsonKind, number>> = {
  null: 0,
  number: 1,
  string: 2,
  boolean: 3,
  array: 5,
  object: 6,
};

/** What a computed column reads of a member, where no subselect may stand and so no `OPENJSON`. */
interface PlainRead {
  /** The text of a scalar, SQL NULL for a container and for a null. */
  readonly scalar: Sql;
  /** The JSON text of a container, SQL NULL for any other value. */
  readonly container: Sql;
  /** Whether the scalar stands in the document without quotes, as a number and a boolean do. */
  readonly isBare: Sql;
  readonly isNull: Sql;
}

const VALUE_KEY = "v";

/**
 * `JSON_VALUE` answers the text of a scalar and not its kind. A document with the member replaced by
 * the one character 0 is shorter by what the member's text takes more, which is the length of a
 * number or a boolean itself, and at least two characters more for a string between its quotes.
 *
 * `JSON_VALUE` answers SQL NULL for a string of more than 4,000 characters, which would index the
 * row as one with no value. The strict read then fails the write instead.
 */
function PlainReadOf(value: Sql): PlainRead {
  const read = ReadOf(value);
  const isRoot = read.path.length === 0;
  const document = isRoot
    ? sql`(N'{"v":' + ${value} + N'}')`
    : Guarded(Respelled(read.document, read.path), "object");
  const keys = isRoot ? [VALUE_KEY] : read.path;
  const path = lit(PathTo(keys));
  const container = sql`JSON_QUERY(${document}, ${path})`;
  const short = sql`JSON_VALUE(${document}, ${path})`;
  const longer = sql`(DATALENGTH(${document}) - DATALENGTH(JSON_MODIFY(${document}, ${path}, 0)) + 2)`;
  const strict = sql`JSON_VALUE(${document}, ${lit(`strict ${PathTo(keys)}`)})`;
  const isLong = sql`${short} IS NULL AND ${container} IS NULL AND ${longer} > 10`;
  return {
    scalar: sql`(CASE WHEN ${isLong} THEN ${strict} ELSE ${short} END ${BINARY})`,
    container,
    isBare: sql`${longer} = DATALENGTH(${short})`,
    isNull: sql`${short} IS NULL AND ${container} IS NULL AND ${longer} = 8`,
  };
}

/** A rank's tag is its one digit, so the tags of the ranks sort in the ranks' order. */
function Tagged(rank: number, text?: Sql): Sql {
  const tag = lit(String(rank));
  return text === undefined ? tag : sql`(${tag} + ${text})`;
}

function RankedText(value: Sql): Sql {
  const { scalar, container, isBare } = PlainReadOf(value);
  const tag = sql`CASE WHEN ${scalar} IN (N'true', N'false') THEN ${Tagged(RANKS.boolean)} ELSE ${Tagged(RANKS.number)} END`;
  return sql`(CASE WHEN ${container} IS NOT NULL THEN CASE LEFT(${container}, 1) WHEN N'[' THEN ${Tagged(RANKS.array, container)} ELSE ${Tagged(RANKS.object, container)} END WHEN ${isBare} THEN ${tag} ELSE ${Tagged(RANKS.string, scalar)} END)`;
}

function RankedNumber(value: Sql): Sql {
  const { scalar, container, isBare, isNull } = PlainReadOf(value);
  return sql`(CASE WHEN ${isBare} THEN CASE ${scalar} WHEN N'true' THEN 1e0 WHEN N'false' THEN 0e0 ELSE TRY_CAST(${scalar} AS float) END WHEN ${container} IS NOT NULL OR ${scalar} IS NOT NULL OR ${isNull} THEN 0e0 END)`;
}

const HELD: Record<KeyColumn["read"], (value: Sql) => Sql> = {
  text: (value) => value,
  string: (value) => {
    const { scalar, isBare } = PlainReadOf(value);
    return sql`(CASE WHEN ${isBare} THEN NULL ELSE ${scalar} END)`;
  },
  double: (value) => {
    const { scalar, isBare } = PlainReadOf(value);
    return sql`(CASE WHEN ${isBare} THEN TRY_CAST(${scalar} AS float) END)`;
  },
  bool: (value) => {
    const { scalar, isBare } = PlainReadOf(value);
    return sql`CAST(CASE WHEN ${isBare} THEN CASE ${scalar} WHEN N'true' THEN 1 WHEN N'false' THEN 0 END END AS bit)`;
  },
  "ranked-text": RankedText,
  "ranked-number": RankedNumber,
};

/** The scalar each read of a member answers. */
const SCALAR_READS = {
  string: "text",
  double: "float",
  bool: "bool",
} as const;

/** An index keys on computed columns, since SQL Server keys none on an expression or on text of any length. */
export const KEY_COLUMNS: KeyColumnSyntax = {
  name: KeyColumnName,
  budgetBytes: KEY_BUDGET_BYTES,
  bytesPerChar: BYTES_PER_CHAR,
  held: (read, value) => HELD[read](value),
  read: (read, value) =>
    read === "text" ? value : As(value, SCALAR_READS[read]),
  ranks: RANKS,
  tagged: Tagged,
};
