import type {
  Categories,
  CategoryCount,
  ColumnProfile,
  ColumnTrait,
  LengthStats,
  Measure,
  MonthCount,
  ValueRange,
} from "@antelopejs/interface-database-catalog";

import { GetDialect, type Row } from "../../connection";
import type { CatalogColumn, NativeFamily } from "../../dialect/external";
import { type Sql, int, sql } from "../../statement";
import {
  FirstRow,
  Mapped,
  type MeasureSession,
  NumberOf,
  ValueOf,
} from "./external-measures";
import { type Source, SOURCE_ALIAS } from "./external-sample";
import { AcceptedDeclarations } from "./external-declarations";
import { FirstRows } from "./render";
import { DecodeCell } from "./result";
import { QualifiedColumn } from "./sql";
import { TIMESTAMP, type SqlType } from "./types";

/** A column with more distinct values than this has no categories. */
const CATEGORY_LIMIT = 25;
/** A value counted fewer times than this is a record, not a category, and is never named. */
const CATEGORY_MIN_ROWS = 5;
const ENUM_LIKE_MIN_ROWS = 100;
const MONTH_LIMIT = 36;
const LABEL_DISTINCT_SHARE = 0.9;
const LABEL_MAX_LENGTH = 80;
const TIME_AXIS_FILLED_SHARE = 0.9;
const TIME_AXIS_MIN_MONTHS = 3;
const MONTHS_PER_YEAR = 12;

/** The families whose values are text a person wrote, which a profile measures by length only. */
const TEXT_FAMILIES: readonly NativeFamily[] = ["text"];
const CATEGORY_FAMILIES: readonly NativeFamily[] = [
  ...TEXT_FAMILIES,
  "enum",
  "int",
  "bigint",
  "bool",
];
const DISTINCT_KINDS: readonly SqlType["kind"][] = [
  "text",
  "float",
  "bool",
  "timestamp",
];

/** A column on its way to a profile: its family, its proposed kind, and how it is read. */
export interface ProfiledColumn {
  name: string;
  family: NativeFamily;
  kind: SqlType;
  quoted: Sql;
  /** The column read as its proposed kind, as registration reads it. */
  read: Sql;
}

export function Profiled(column: CatalogColumn): ProfiledColumn | undefined {
  const dialect = GetDialect();
  const family = dialect.external.types.family(column);
  const [proposed] = AcceptedDeclarations(dialect, column);
  const reading =
    proposed && dialect.external.types.reading(proposed.kind, column);
  if (!family || !proposed || !reading) {
    return undefined;
  }
  const quoted = dialect.external.measures.ordered(
    column,
    QualifiedColumn(SOURCE_ALIAS, column.name),
  );
  return {
    name: column.name,
    family,
    kind: proposed.kind,
    quoted,
    read: reading.value(quoted),
  };
}

/** A date read as the instant registration reads it, an enum by its label, a number as one. */
function RangeExpression(column: ProfiledColumn): Sql | undefined {
  if (column.family === "enum") {
    return column.quoted;
  }
  if (column.kind.kind === "timestamp") {
    return column.read;
  }
  return column.kind.kind === "float"
    ? GetDialect().sql.scalar.cast(column.quoted, "float")
    : undefined;
}

function IsText(column: ProfiledColumn): boolean {
  return TEXT_FAMILIES.includes(column.family);
}

/** Whether a column's values can be categories, so its range ends only at values counted often enough. */
function IsCounted(column: ProfiledColumn): boolean {
  return (
    column.family === "enum" ||
    column.family === "int" ||
    column.family === "bigint"
  );
}

/**
 * The ends of an enum or integer column, taken among values counted at least
 * {@link CATEGORY_MIN_ROWS} times, counted as stored, inside the statement, so a rare value never
 * leaves the database. The statement is a measure of its own: its grouping can outlast the
 * measure's timeout on a large table, which must not take the base measures with it.
 */
function CountedRangeSql(column: ProfiledColumn, source: Source): Sql {
  const ranged = sql`counted.ranged`;
  const end =
    column.family === "enum"
      ? ranged
      : GetDialect().sql.scalar.cast(ranged, "float");
  return sql`SELECT MIN(${end}) AS min_value, MAX(${end}) AS max_value
    FROM (SELECT ${column.quoted} AS ranged FROM ${source.from}
      WHERE ${column.quoted} IS NOT NULL GROUP BY ${column.quoted} HAVING COUNT(*) >= ${int(CATEGORY_MIN_ROWS)}) AS counted`;
}

function BaseSql(column: ProfiledColumn, source: Source): Sql {
  const range = IsCounted(column) ? undefined : RangeExpression(column);
  const length = GetDialect().external.measures.length(column.quoted);
  const extreme = (name: Sql) => (range ? sql`${name}(${range})` : sql`NULL`);
  const sized = (name: Sql) =>
    IsText(column) ? sql`${name}(${length})` : sql`NULL`;
  return sql`SELECT COUNT(*) - COUNT(${column.quoted}) AS nulls,
    ${extreme(sql`MIN`)} AS min_value, ${extreme(sql`MAX`)} AS max_value,
    ${sized(sql`MIN`)} AS min_length, ${sized(sql`AVG`)} AS avg_length, ${sized(sql`MAX`)} AS max_length
    FROM ${source.from}`;
}

/** One end of a range: an instant as ISO text, an enum label as itself, a number as one. */
function RangeEnd(column: ProfiledColumn, row: Row, name: string) {
  const cell = row.get(name);
  if (cell === null || cell === undefined) {
    return undefined;
  }
  if (column.kind.kind === "timestamp") {
    const instant = DecodeCell(cell, TIMESTAMP);
    return instant instanceof Date ? instant.toISOString() : undefined;
  }
  return column.family === "enum" ? String(cell) : Number(cell);
}

function RangeValue(column: ProfiledColumn, row: Row): ValueRange | undefined {
  const min = RangeEnd(column, row, "min_value");
  const max = RangeEnd(column, row, "max_value");
  return min === undefined || max === undefined ? undefined : { min, max };
}

function LengthValue(row: Row): LengthStats | undefined {
  const min = NumberOf(row, "min_length");
  const avg = NumberOf(row, "avg_length");
  const max = NumberOf(row, "max_length");
  return min === null || avg === null || max === null
    ? undefined
    : { min, avg, max };
}

interface BaseMeasures {
  nulls: Measure<number>;
  range?: Measure<ValueRange>;
  length?: Measure<LengthStats>;
}

function Present<T>(value: T | undefined): Measure<T> {
  return value === undefined
    ? { status: "error", code: "empty" }
    : { status: "ok", value };
}

async function MeasureBase(
  session: MeasureSession,
  column: ProfiledColumn,
  source: Source,
): Promise<BaseMeasures> {
  const measured = await session.measure(BaseSql(column, source));
  const base: BaseMeasures = {
    nulls: FirstRow(measured, (row) => NumberOf(row, "nulls") ?? 0),
  };
  const row = ValueOf(measured)?.[0];
  if (IsCounted(column)) {
    const ranged = await session.measure(CountedRangeSql(column, source));
    const first = ValueOf(ranged)?.[0];
    base.range =
      ranged.status === "ok"
        ? Present(first && RangeValue(column, first))
        : ranged;
  } else if (RangeExpression(column)) {
    base.range =
      measured.status === "ok"
        ? Present(row && RangeValue(column, row))
        : measured;
  }
  if (IsText(column)) {
    base.length =
      measured.status === "ok" ? Present(row && LengthValue(row)) : measured;
  }
  return base;
}

async function MeasureDistinct(
  session: MeasureSession,
  column: ProfiledColumn,
  source: Source,
): Promise<Measure<number> | undefined> {
  if (!DISTINCT_KINDS.includes(column.kind.kind)) {
    return undefined;
  }
  const measured = await session.measure(
    sql`SELECT COUNT(DISTINCT ${column.quoted}) AS distinct_values FROM ${source.from}`,
  );
  return FirstRow(measured, (row) => NumberOf(row, "distinct_values") ?? 0);
}

/** How a category is named: a number as one, a boolean as one, anything else as its text. */
function CategoryValue(column: ProfiledColumn, key: Sql): Sql {
  const scalar = GetDialect().sql.scalar;
  switch (column.family) {
    case "int":
    case "bigint":
      return scalar.cast(key, "float");
    case "bool":
      return scalar.cast(key, "bool");
    default:
      return scalar.cast(key, "text");
  }
}

/**
 * What a column's rows are counted by: an integer as stored, so no conversion merges values that
 * differ, such as two `BIGINT` values one `DOUBLE` cannot tell apart; any other value as it is named.
 */
function CountedKey(column: ProfiledColumn): Sql {
  return IsInteger(column)
    ? column.quoted
    : CategoryValue(column, column.quoted);
}

function IsInteger(column: ProfiledColumn): boolean {
  return column.family === "int" || column.family === "bigint";
}

function CategoryOf(column: ProfiledColumn, row: Row): CategoryCount {
  const cell = row.get("category") ?? null;
  const rows = NumberOf(row, "category_rows") ?? 0;
  if (column.family === "bool") {
    return { value: Number(cell) !== 0, rows };
  }
  if (column.family === "int" || column.family === "bigint") {
    return { value: Number(cell), rows };
  }
  return { value: String(cell), rows };
}

/**
 * The most frequent values, at most one more than {@link CATEGORY_LIMIT}, with every value counted
 * fewer than {@link CATEGORY_MIN_ROWS} times folded into one row of `NULL` category inside the
 * statement, so a rare value never leaves the database.
 */
function CategoriesSql(column: ProfiledColumn, source: Source): Sql {
  const key = sql`ranked.category_key`;
  const named = IsInteger(column) ? CategoryValue(column, key) : key;
  const ranked = FirstRows(
    GetDialect(),
    sql`counted.category_key, COUNT(*) AS category_rows`,
    sql`FROM (SELECT ${CountedKey(column)} AS category_key FROM ${source.from} WHERE ${column.quoted} IS NOT NULL) AS counted GROUP BY counted.category_key ORDER BY 2 DESC, 1`,
    { count: CATEGORY_LIMIT + 1, ordered: true },
  );
  return sql`SELECT named.category, SUM(named.category_rows) AS category_rows
    FROM (SELECT CASE WHEN ranked.category_rows >= ${int(CATEGORY_MIN_ROWS)} THEN ${named} END AS category, ranked.category_rows
      FROM (${ranked}) AS ranked) AS named
    GROUP BY named.category ORDER BY 2 DESC, 1`;
}

/** Each named row as a category; the `NULL` row, when there is one, is `other`. */
function AsCategories(column: ProfiledColumn, rows: Row[]): Categories {
  const values: CategoryCount[] = [];
  let other = 0;
  for (const row of rows) {
    if ((row.get("category") ?? null) === null) {
      other = NumberOf(row, "category_rows") ?? 0;
    } else {
      values.push(CategoryOf(column, row));
    }
  }
  return { values, other };
}

async function MeasureCategories(
  session: MeasureSession,
  column: ProfiledColumn,
  source: Source,
  distinct: number | undefined,
): Promise<Measure<Categories> | undefined> {
  const isCategorical =
    column.family === "enum" || (distinct ?? Infinity) <= CATEGORY_LIMIT;
  if (!CATEGORY_FAMILIES.includes(column.family) || !isCategorical) {
    return undefined;
  }
  const measured = await session.measure(CategoriesSql(column, source));
  return Mapped(measured, (rows) => AsCategories(column, rows));
}

async function MeasureMonths(
  session: MeasureSession,
  column: ProfiledColumn,
  source: Source,
): Promise<Measure<MonthCount[]> | undefined> {
  if (column.kind.kind !== "timestamp") {
    return undefined;
  }
  const month = GetDialect().external.measures.month(column.read);
  const measured = await session.measure(
    FirstRows(
      GetDialect(),
      sql`counted.month, COUNT(*) AS month_rows`,
      sql`FROM (SELECT ${month} AS month FROM ${source.from} WHERE ${column.read} IS NOT NULL) AS counted GROUP BY counted.month ORDER BY 1 DESC`,
      { count: MONTH_LIMIT, ordered: true },
    ),
  );
  return Mapped(measured, (rows) =>
    rows
      .map((row) => ({
        month: String(row.get("month")),
        rows: NumberOf(row, "month_rows") ?? 0,
      }))
      .reverse(),
  );
}

/** Calendar months a range spans, both ends counted. */
function MonthsSpanned(range: ValueRange): number {
  const start = new Date(String(range.min));
  const end = new Date(String(range.max));
  return (
    (end.getUTCFullYear() - start.getUTCFullYear()) * MONTHS_PER_YEAR +
    end.getUTCMonth() -
    start.getUTCMonth() +
    1
  );
}

/** What the relation's keys and references say about a column, for its traits. */
export interface ColumnRoles {
  keys: Set<string>;
  references: Set<string>;
}

interface TraitFacts {
  column: ProfiledColumn;
  profile: ColumnProfile;
  rows: number | undefined;
  roles: ColumnRoles;
}

type TraitRule = (facts: TraitFacts) => boolean;

function Filled(facts: TraitFacts): number | undefined {
  const nulls = ValueOf(facts.profile.nulls);
  return facts.rows === undefined || nulls === undefined
    ? undefined
    : facts.rows - nulls;
}

const TRAIT_RULES: Record<ColumnTrait, TraitRule> = {
  "enum-like": (facts) =>
    facts.column.family === "enum" ||
    (CATEGORY_FAMILIES.includes(facts.column.family) &&
      (ValueOf(facts.profile.distinct) ?? Infinity) <= CATEGORY_LIMIT &&
      (facts.rows ?? 0) >= ENUM_LIKE_MIN_ROWS),
  "identifier-like": (facts) =>
    (facts.rows ?? 0) > 0 &&
    ValueOf(facts.profile.nulls) === 0 &&
    ValueOf(facts.profile.distinct) === facts.rows,
  "label-candidate": (facts) => {
    const filled = Filled(facts) ?? 0;
    const distinct = ValueOf(facts.profile.distinct) ?? 0;
    const length = ValueOf(facts.profile.length);
    return (
      IsText(facts.column) &&
      filled > 0 &&
      distinct >= LABEL_DISTINCT_SHARE * filled &&
      length !== undefined &&
      length.avg <= LABEL_MAX_LENGTH
    );
  },
  "time-axis": (facts) => {
    const range = ValueOf(facts.profile.range);
    return (
      facts.column.kind.kind === "timestamp" &&
      range !== undefined &&
      (Filled(facts) ?? 0) >=
        TIME_AXIS_FILLED_SHARE * (facts.rows ?? Infinity) &&
      MonthsSpanned(range) >= TIME_AXIS_MIN_MONTHS
    );
  },
  measure: (facts) =>
    facts.column.kind.kind === "float" &&
    !facts.roles.keys.has(facts.column.name) &&
    !facts.roles.references.has(facts.column.name),
};

function IsTrait(name: string): name is ColumnTrait {
  return Object.hasOwn(TRAIT_RULES, name);
}

function TraitsOf(facts: TraitFacts): ColumnTrait[] {
  return Object.keys(TRAIT_RULES)
    .filter(IsTrait)
    .filter((trait) => TRAIT_RULES[trait](facts));
}

export async function ProfileColumn(
  session: MeasureSession,
  column: ProfiledColumn,
  source: Source,
  rows: number | undefined,
  roles: ColumnRoles,
): Promise<ColumnProfile> {
  const base = await MeasureBase(session, column, source);
  const distinct = await MeasureDistinct(session, column, source);
  const categories = await MeasureCategories(
    session,
    column,
    source,
    ValueOf(distinct),
  );
  const months = await MeasureMonths(session, column, source);
  const profile: ColumnProfile = { name: column.name, ...base, traits: [] };
  if (distinct) {
    profile.distinct = distinct;
  }
  if (categories) {
    profile.categories = categories;
  }
  if (months) {
    profile.months = months;
  }
  profile.traits = TraitsOf({ column, profile, rows, roles });
  return profile;
}
