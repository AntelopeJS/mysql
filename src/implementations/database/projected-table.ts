import type { QueryStage } from "@antelopejs/interface-database/common";

import { ident, type Sql, sql } from "../../statement";
import { KeptField } from "./kept-fields";
import { type KeptMembers, KeptThrough } from "./kept-members";
import { OUTPUT_COLUMN, type Relation, TableRelation } from "./relation";
import { HasFlag, type RelationFlag } from "./relation-flags";
import { JsonRowSource, PATH_SEPARATOR } from "./row-source";
import { type Compiled, QualifiedColumn, ReadsRelation } from "./sql";
import { IsJsonBacked } from "./types";
import { ID_COLUMN } from "./utils";

/** The stages that choose and sort the rows of a table, and make nothing of them. */
const CHOOSING: ReadonlySet<string> = new Set([
  "filter",
  "get",
  "getAll",
  "between",
  "orderBy",
]);

/** What ends the rows a condition on the table's own columns can still choose among. */
const CHOSEN: readonly RelationFlag[] = [
  "limit",
  "offset",
  "distinct",
  "aggregated",
];

/** A table whose select makes a document of each of its rows. */
export interface ProjectedTable {
  /** The table's rows, at the alias of that select. */
  readonly rows: Relation;
  /** The document that select makes of a row, and what it keeps of the row. */
  readonly document: Compiled;
  readonly kept: KeptMembers;
}

/**
 * The table under the projection of a query, where the select that makes its documents reads the
 * table itself. `stages` are those of the query past its root. Nothing on an engine that computes a
 * derived table's documents once for all the rows that read it.
 */
export function ProjectedTableOf(
  relation: Relation,
  stages: readonly QueryStage[],
): ProjectedTable | undefined {
  const { dialect, table, projection, from, alias } = relation;
  const { aheadOfLookup } = dialect.sql.rows;
  if (!aheadOfLookup || !table || !projection || HasFlag(relation, CHOSEN)) {
    return undefined;
  }
  const kept = KeptThrough(stages.filter(({ stage }) => !CHOOSING.has(stage)));
  const rows = TableRelation(dialect, from, alias, table);
  return kept && { rows, document: projection, kept };
}

/** The member `name` of a table's documents as a name of an index, a sort or a lookup reads it, off the column that holds it. */
export function StoredMember(
  { rows, kept }: ProjectedTable,
  name: string,
): Compiled | undefined {
  const value = KeptField(rows, name, kept);
  const isPath = value && IsJsonBacked(value.type);
  return isPath && name.includes(PATH_SEPARATOR) ? undefined : value;
}

/** The document of each row a join found, SQL NULL where it missed the row. */
export interface JoinedDocument {
  readonly value: Compiled;
  /** The FROM item of the join's table where `mapped` is made of its rows, which holds the document if that reads it. */
  readonly itemFor: (table: Sql, mapped: Sql) => Sql;
}

/**
 * The document of a projected table joined as itself. The table holds it at `alias` where the engine
 * joins a value laterally, below the join that may miss the row. Elsewhere each read spells it.
 */
export function JoinedDocumentOf(
  { rows, document: { sql: document, type } }: ProjectedTable,
  mayMiss: boolean,
  alias: string,
): JoinedDocument {
  const held = rows.dialect.sql.rows.lookup(
    sql`SELECT ${document} AS ${ident(OUTPUT_COLUMN)}`,
    alias,
    OUTPUT_COLUMN,
  );
  if (held.join) {
    const { join, value } = held;
    return {
      value: { sql: value, type },
      itemFor: (table, mapped) =>
        ReadsRelation(mapped, alias) ? sql`(${table} ${join})` : table,
    };
  }
  const present = QualifiedColumn(rows.alias, ID_COLUMN);
  const made = sql`(CASE WHEN ${present} IS NOT NULL THEN ${document} END)`;
  return {
    value: { sql: mayMiss ? made : document, type },
    itemFor: (table) => table,
  };
}

/** A row of a projected table joined as itself: its document, whose kept members are read off their columns. */
export class ProjectedRowSource extends JsonRowSource {
  public constructor(
    private readonly table: ProjectedTable,
    document: Compiled,
  ) {
    super(table.rows.dialect, document);
  }

  public override field(
    name: string,
    def?: Compiled,
    nextAlias?: () => string,
  ): Compiled {
    const { rows, kept } = this.table;
    const column = def ? undefined : KeptField(rows, name, kept);
    return column ?? super.field(name, def, nextAlias);
  }
}
