import type {
  EstimateSource,
  RelationKind,
} from "@antelopejs/interface-database-catalog";

import type { Row } from "../../driver";
import {
  IsDocument,
  IsNumber,
  IsString,
} from "../../implementations/database/guards";
import { type Sql, ident, int, join, param, sql } from "../../statement";
import type {
  CatalogColumn,
  CatalogIndex,
  ExternalCatalogSyntax,
  NamedRelation,
  ReferenceRow,
  RelationAccess,
  RelationRow,
} from "../external";

const RELATION_KINDS = sql`('r', 'p', 'v', 'm', 'f')`;

const KINDS: ReadonlyMap<string, RelationKind> = new Map([
  ["r", "table"],
  ["p", "partitioned"],
  ["v", "view"],
  ["m", "materialized"],
  ["f", "foreign"],
]);

const IDENTITIES: ReadonlyMap<string, CatalogColumn["identity"]> = new Map([
  ["a", "always"],
  ["d", "by default"],
]);

/** Names as one bound value: a JSON array of them, read as the `text[]` an `= ANY` takes. */
function Names(names: readonly string[]): Sql {
  return sql`ARRAY(SELECT jsonb_array_elements_text(${param(JSON.stringify(names))}::jsonb))`;
}

/** A list of names as JSON text, which is how a cell carries one. */
function NameList(query: Sql): Sql {
  return sql`to_json(ARRAY(${query}))::text`;
}

/** What the account may do with a relation, however the privileges reached it, as {@link ParseAccess} reads it. */
const ACCESS = sql`n.nspname AS rel_schema, c.relname AS rel_name,
    has_table_privilege(c.oid, 'SELECT') AS can_select, has_any_column_privilege(c.oid, 'SELECT') AS some_columns,
    has_table_privilege(c.oid, 'INSERT') AS can_insert, has_table_privilege(c.oid, 'UPDATE') AS can_update,
    has_table_privilege(c.oid, 'DELETE') AS can_delete`;

/** The relations the account may see that `filter` keeps, partitions left out as part of their parent. */
function Visible(filter: Sql): Sql {
  return sql`WHERE c.relkind IN ${RELATION_KINDS} AND NOT c.relispartition
    AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%'
    AND has_schema_privilege(n.oid, 'USAGE') AND ${filter}`;
}

function InSchemas(schemas: readonly string[] | undefined): Sql {
  return schemas ? sql`n.nspname = ANY(${Names(schemas)})` : sql`true`;
}

/** The relations `filter` keeps, each with its rows as counted; a partitioned parent's are the sum of its leaves'. */
function Relations(filter: Sql): Sql {
  return sql`WITH leaves AS (
    SELECT c.oid, coalesce(sum(CASE WHEN l.reltuples >= 0 THEN l.reltuples END), 0) AS statistics,
      coalesce(sum(s.n_live_tup), 0) AS live, bool_and(l.reltuples >= 0) AS analyzed
    FROM pg_class c
    JOIN LATERAL pg_partition_tree(c.oid) t ON t.isleaf
    JOIN pg_class l ON l.oid = t.relid
    LEFT JOIN pg_stat_all_tables s ON s.relid = l.oid
    WHERE c.relkind = 'p'
    GROUP BY c.oid
  )
  SELECT ${ACCESS}, c.relkind::text AS rel_kind,
    CASE WHEN coalesce(p.analyzed, c.reltuples >= 0) THEN coalesce(p.statistics, c.reltuples) END::float8 AS rel_statistics,
    coalesce(p.live, s.n_live_tup)::float8 AS rel_live,
    obj_description(c.oid, 'pg_class') AS rel_comment
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_stat_all_tables s ON s.relid = c.oid
  LEFT JOIN leaves p ON p.oid = c.oid
  ${Visible(filter)}
  ORDER BY n.nspname, c.relname`;
}

/** The relations that hold the names, as `r`, each beside the place of its name in the list, as `w`. */
function Named(relations: readonly NamedRelation[]): Sql {
  const names = relations.map(
    ({ schema, name }, place) =>
      sql`(${int(place)}, ${param(schema)}::name, ${param(name)}::name)`,
  );
  return sql`(VALUES ${join(names, sql`, `)}) AS w (place, namespace, name)
  JOIN pg_namespace rn ON rn.nspname = w.namespace
  JOIN pg_class r ON r.relnamespace = rn.oid AND r.relname = w.name AND r.relkind IN ${RELATION_KINDS}`;
}

function Text(row: Row, column: string): string {
  return OptionalText(row, column) ?? "";
}

function OptionalText(row: Row, column: string): string | null {
  const cell = row.get(column);
  return cell === null || cell === undefined ? null : String(cell);
}

function Flag(row: Row, column: string): boolean {
  return Number(row.get(column)) === 1;
}

function List(row: Row, column: string): string[] {
  const names: unknown = JSON.parse(Text(row, column));
  return Array.isArray(names) ? names.filter(IsString) : [];
}

function ParseAccess(row: Row): RelationAccess {
  return {
    schema: Text(row, "rel_schema"),
    name: Text(row, "rel_name"),
    readable: Flag(row, "can_select"),
    someColumns: Flag(row, "some_columns"),
    insert: Flag(row, "can_insert"),
    update: Flag(row, "can_update"),
    delete: Flag(row, "can_delete"),
  };
}

/** The statistics of an analyzed relation, else the live rows the server counts without `ANALYZE`. */
function CountedRows(row: Row): RelationRow["counted"] {
  const sources: readonly (readonly [string, EstimateSource])[] = [
    ["rel_statistics", "statistics"],
    ["rel_live", "live-tuples"],
  ];
  for (const [column, source] of sources) {
    const rows = OptionalText(row, column);
    if (rows !== null) {
      return { rows: Number(rows), source };
    }
  }
  return undefined;
}

function ParseRelation(row: Row): RelationRow {
  const kind = KINDS.get(Text(row, "rel_kind"));
  if (!kind) {
    throw new Error(
      `Relation ${Text(row, "rel_schema")}.${Text(row, "rel_name")} has the unlisted kind '${Text(row, "rel_kind")}'`,
    );
  }
  return {
    ...ParseAccess(row),
    kind,
    counted: CountedRows(row),
    comment: OptionalText(row, "rel_comment"),
  };
}

/** A column, its type resolved through a domain to the one under it. */
function ParseColumn(row: Row): CatalogColumn {
  const labels = OptionalText(row, "enum_labels");
  return {
    name: Text(row, "name"),
    native: Text(row, "native"),
    dataType: Text(row, "data_type"),
    typeSchema: Text(row, "type_schema"),
    compared: Text(row, "base_type"),
    element: OptionalText(row, "element"),
    notNull: Flag(row, "not_null"),
    hasDefault: Flag(row, "has_default"),
    defaultExpression: OptionalText(row, "default_value"),
    generated: Flag(row, "generated"),
    identity: IDENTITIES.get(Text(row, "identity")) ?? null,
    comment: OptionalText(row, "comment"),
    enumLabels: labels === null ? null : List(row, "enum_labels"),
    charset: null,
    collation: null,
  };
}

/** An index of another method than a btree has no leading columns, and a partial one holds some rows only. */
function ParseIndexes(rows: readonly Row[]): CatalogIndex[] {
  return rows.map((row) => ({
    name: Text(row, "name"),
    primary: Flag(row, "is_primary"),
    unique: Flag(row, "is_unique"),
    total: Flag(row, "total"),
    serves: Flag(row, "btree") && Flag(row, "total"),
    notNull: Flag(row, "not_null"),
    columns: List(row, "column_names"),
  }));
}

function ParseReferences(rows: readonly Row[]): ReferenceRow[] {
  return rows.map((row) => ({
    name: Text(row, "name"),
    fromRelation: Text(row, "from_relation"),
    fromColumns: List(row, "from_columns"),
    toRelation: Text(row, "to_relation"),
    toColumns: List(row, "to_columns"),
  }));
}

/** The planner's row estimate, off the root of a plan read as JSON. */
function ParsePlannedRows(rows: readonly Row[]): number | null {
  const [column] = rows[0]?.entries() ?? [];
  const plans: unknown = JSON.parse(String(column?.[1]));
  const root: unknown = Array.isArray(plans) ? plans[0] : undefined;
  const plan: unknown = IsDocument(root) ? root.Plan : undefined;
  const planned: unknown = IsDocument(plan) ? plan["Plan Rows"] : undefined;
  return IsNumber(planned) ? planned : null;
}

/** The names of a constraint's columns on one of its sides, in key order. */
function KeyColumns(relation: Sql, key: Sql): Sql {
  return NameList(sql`SELECT a.attname FROM unnest(con.${key}) WITH ORDINALITY k(n, o)
      JOIN pg_attribute a ON a.attrelid = con.${relation} AND a.attnum = k.n ORDER BY k.o`);
}

/** The numbers of the columns the index `x` keys on, without those it only includes. */
const KEY_COLUMNS = sql`(x.indkey::int2[])[0:x.indnkeyatts - 1]`;

export const EXTERNAL_CATALOG: ExternalCatalogSyntax = {
  relations: (schemas) => Relations(InSchemas(schemas)),
  namedRelations: (names) =>
    Relations(sql`(n.nspname || '.' || c.relname) = ANY(${Names(names)})`),
  parseRelation: ParseRelation,
  access: (schemas) =>
    sql`SELECT ${ACCESS} FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace ${Visible(InSchemas(schemas))}`,
  parseAccess: ParseAccess,
  columns: (
    relations,
  ) => sql`SELECT w.place AS place, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS native,
    b.typname AS data_type, bn.nspname AS type_schema, format_type(b.oid, NULL) AS base_type,
    e.typname AS element, a.attnotnull AS not_null, a.atthasdef AS has_default,
    pg_get_expr(d.adbin, d.adrelid) AS default_value,
    a.attgenerated <> '' AS generated, a.attidentity::text AS identity,
    col_description(a.attrelid, a.attnum) AS comment,
    CASE WHEN b.typtype = 'e' THEN ${NameList(sql`SELECT l.enumlabel FROM pg_enum l WHERE l.enumtypid = b.oid ORDER BY l.enumsortorder`)} END AS enum_labels
  FROM ${Named(relations)}
  JOIN pg_attribute a ON a.attrelid = r.oid
  JOIN pg_type t ON t.oid = a.atttypid
  JOIN pg_type b ON b.oid = CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END
  JOIN pg_namespace bn ON bn.oid = b.typnamespace
  LEFT JOIN pg_type e ON e.oid = b.typelem AND b.typcategory = 'A'
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attnum > 0 AND NOT a.attisdropped
  ORDER BY w.place, a.attnum`,
  parseColumn: ParseColumn,
  indexes: (
    relations,
  ) => sql`SELECT w.place AS place, i.relname AS name, x.indisprimary AS is_primary, x.indisunique AS is_unique,
    m.amname = 'btree' AS btree, x.indisvalid AND x.indpred IS NULL AND x.indexprs IS NULL AS total,
    NOT EXISTS (
      SELECT 1 FROM unnest(${KEY_COLUMNS}) k(n)
      JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = k.n
      WHERE NOT a.attnotnull
    ) AS not_null,
    ${NameList(sql`SELECT a.attname FROM unnest(${KEY_COLUMNS}) WITH ORDINALITY k(n, o)
      JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = k.n ORDER BY k.o`)} AS column_names
  FROM ${Named(relations)}
  JOIN pg_index x ON x.indrelid = r.oid
  JOIN pg_class i ON i.oid = x.indexrelid
  JOIN pg_am m ON m.oid = i.relam
  ORDER BY w.place, i.relname`,
  parseIndexes: ParseIndexes,
  references: (relations) => sql`SELECT w.place AS place, con.conname AS name,
    fn.nspname || '.' || fc.relname AS from_relation, ${KeyColumns(ident("conrelid"), ident("conkey"))} AS from_columns,
    tn.nspname || '.' || tc.relname AS to_relation, ${KeyColumns(ident("confrelid"), ident("confkey"))} AS to_columns
  FROM ${Named(relations)}
  JOIN pg_constraint con ON r.oid IN (con.conrelid, con.confrelid)
  JOIN pg_class fc ON fc.oid = con.conrelid
  JOIN pg_namespace fn ON fn.oid = fc.relnamespace
  JOIN pg_class tc ON tc.oid = con.confrelid
  JOIN pg_namespace tn ON tn.oid = tc.relnamespace
  WHERE con.contype = 'f' AND con.conparentid = 0
  ORDER BY w.place, con.conname`,
  parseReferences: ParseReferences,
  info: () =>
    sql`SELECT current_setting('server_version') AS version, current_database() AS database, current_user AS role`,
  parseInfo: (row) => ({
    version: Text(row, "version"),
    database: Text(row, "database"),
    role: Text(row, "role"),
  }),
  plannedRows: (schema, table) =>
    sql`EXPLAIN (FORMAT JSON) SELECT * FROM ${ident(schema)}.${ident(table)}`,
  parsePlannedRows: ParsePlannedRows,
};
