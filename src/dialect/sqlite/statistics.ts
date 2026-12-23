import type { TableName } from "../names";
import type { IndexPlan } from "../../implementations/database/plan";
import { type Sql, lit, sql } from "../../statement";
import { KeysOf } from "./indexes";

/** What SQLite is told that every table holds, every instance of it, and every value of a whole key. */
const TABLE_ROWS = 1_000_000;
const INSTANCE_ROWS = 100_000;
const KEY_ROWS = 10;

/** Fewer than by any other index, so a read of a whole instance goes through its primary key. */
const INSTANCE_ROWS_BY_KEY = 90_000;

/** An index, and the rows that share its first column, its first two, and so on to all of them. */
interface Statistic {
  readonly index: string;
  readonly rows: readonly number[];
}

/** The index SQLite makes by itself for the primary key of a table. */
export function PrimaryKeyStatistic({ table }: TableName): Statistic {
  return {
    index: `sqlite_autoindex_${table}_1`,
    rows: [INSTANCE_ROWS_BY_KEY, 1],
  };
}

export function IndexStatistic({ name, parts, unique }: IndexPlan): Statistic {
  const isScoped = parts[0]?.kind === "instance";
  const keys = parts
    .slice(isScoped ? 1 : 0)
    .flatMap((part) => KeysOf(part, unique));
  const rows = keys.map((_, position) =>
    Math.min(KEY_ROWS ** (keys.length - position), INSTANCE_ROWS / KEY_ROWS),
  );
  rows.splice(unique ? -1 : rows.length, 1, 1);
  return { index: name, rows: isScoped ? [INSTANCE_ROWS, ...rows] : rows };
}

/** Reads the statistics again, on this connection, and makes their table where there is none. */
const LOADED = sql`ANALYZE sqlite_schema`;

/**
 * Makes a table or an index, with the statistics SQLite plans by.
 *
 * They are the module's own and never change, so a plan depends on the query and the declared
 * indexes alone. With none, SQLite takes an instance for ten rows, and a range for fewer rows than
 * an equality. The ones it gathers hold one average per index, by which it reads a table of one large
 * instance whole for a small one that came later. Other connections load them as they notice what is
 * made, so the statistic is there before it is.
 */
export function WithStatistics(
  { table }: TableName,
  { index, rows }: Statistic,
  create: Sql,
): readonly Sql[] {
  const stated = sql`${lit(table)}, ${lit(index)}, ${lit([TABLE_ROWS, ...rows].join(" "))}`;
  return [
    LOADED,
    sql`INSERT INTO sqlite_stat1 (tbl, idx, stat) SELECT ${stated} WHERE NOT EXISTS (SELECT 1 FROM sqlite_stat1 AS s WHERE s.idx = ${lit(index)})`,
    create,
    LOADED,
  ];
}
