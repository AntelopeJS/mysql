import type {
  RelationKind,
  SampleInfo,
} from "@antelopejs/interface-database-catalog";

import { GetDialect } from "../../connection";
import type { RelationRow, SamplingSyntax } from "../../dialect/external";
import { type Sql, ident, sql } from "../../statement";
import { FirstRows } from "./render";
import { QualifiedColumn } from "./sql";

/** Above this many estimated rows a relation is sampled rather than read whole. */
export const SAMPLE_THRESHOLD_ROWS = 1_000_000;
const SAMPLE_TARGET_ROWS = 100_000;
const PERCENT = 100;

/** The alias every measure reads its relation under. */
export const SOURCE_ALIAS = "r";

/** What every measure reads `FROM`, and how it was cut down. */
export interface Source {
  from: Sql;
  sample: SampleInfo | null;
}

export function RelationTable(row: RelationRow): Sql {
  return sql`${ident(row.schema)}.${ident(row.name)}`;
}

/** The kinds of relation that hold no rows of their own to pick from. */
const UNSTORED: readonly RelationKind[] = ["view", "foreign"];

/** The rows of a table `sampling` keeps, which still scans it under the measure's timeout. */
function Kept(
  sampling: Extract<SamplingSyntax, { kind: "rows" }>,
  key: readonly string[],
  estimate: number,
): Sql {
  if (key.length === 0) {
    return sampling.randomly(SAMPLE_TARGET_ROWS / estimate);
  }
  const columns = key.map((column) => QualifiedColumn(SOURCE_ALIAS, column));
  const text =
    columns.length === 1
      ? columns[0]
      : GetDialect().sql.scalar.concat(
          columns.flatMap((column, position) =>
            position === 0 ? [column] : [sql`','`, column],
          ),
        );
  return sampling.byKey(text, Math.ceil(estimate / SAMPLE_TARGET_ROWS));
}

/**
 * A relation's rows, sampled above {@link SAMPLE_THRESHOLD_ROWS} to read about
 * {@link SAMPLE_TARGET_ROWS}, the same rows every time. An engine that samples blocks reads only
 * those. On any other, a table keeps the rows whose key hashes into one bucket of as many as it
 * takes, and a table without a key a seeded random share. A view or a foreign table is read up to
 * its first {@link SAMPLE_TARGET_ROWS} rows.
 */
export function SourceFor(
  row: RelationRow,
  estimate: number | null,
  key: readonly string[],
  alias = SOURCE_ALIAS,
): Source {
  const table = RelationTable(row);
  if (estimate === null || estimate <= SAMPLE_THRESHOLD_ROWS) {
    return { from: sql`${table} AS ${ident(alias)}`, sample: null };
  }
  const percent = Math.min(PERCENT, (SAMPLE_TARGET_ROWS / estimate) * PERCENT);
  const sample = { percent, rows: 0 };
  if (UNSTORED.includes(row.kind)) {
    const first = FirstRows(GetDialect(), sql`*`, sql`FROM ${table}`, {
      count: SAMPLE_TARGET_ROWS,
      ordered: false,
    });
    return {
      from: sql`(${first}) AS ${ident(alias)}`,
      sample,
    };
  }
  const { sampling } = GetDialect().external.measures;
  if (sampling.kind === "blocks") {
    return {
      from: sql`${table} AS ${ident(alias)} ${sampling.clause(percent)}`,
      sample,
    };
  }
  const kept = Kept(sampling, key, estimate);
  return {
    from: sql`(SELECT * FROM ${table} AS ${ident(SOURCE_ALIAS)} WHERE ${kept}) AS ${ident(alias)}`,
    sample,
  };
}
