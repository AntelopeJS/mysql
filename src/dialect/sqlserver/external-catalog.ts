import type { RelationKind } from "@antelopejs/interface-database-catalog";

import type { Row } from "../../driver";
import { IsString } from "../../implementations/database/guards";
import { type Sql, param, sql } from "../../statement";
import type {
  CatalogColumn,
  CatalogIndex,
  ExternalCatalogSyntax,
  NamedRelation,
  ReferenceRow,
  RelationAccess,
  RelationRow,
} from "../external";

const KINDS: ReadonlyMap<string, RelationKind> = new Map([
  ["table", "table"],
  ["partitioned", "partitioned"],
  ["external", "foreign"],
  ["view", "view"],
]);

/** A list of names, bound as one value. */
function Names(names: readonly string[]): Sql {
  return sql`(SELECT [value] COLLATE DATABASE_DEFAULT FROM OPENJSON(${param(JSON.stringify(names))}))`;
}

/** The names a select answers under `n`, in the order of `o`, as the text of a JSON list. */
function NameList(query: Sql): Sql {
  return sql`(SELECT N'[' + ISNULL(STRING_AGG(N'"' + STRING_ESCAPE(CAST(l.n AS nvarchar(max)), 'json') + N'"', N',') WITHIN GROUP (ORDER BY l.o), N'') + N']' FROM (${query}) AS l)`;
}

const OBJECT = sql`QUOTENAME(s.name) + N'.' + QUOTENAME(o.name)`;

function MayDo(permission: Sql): Sql {
  return sql`HAS_PERMS_BY_NAME(${OBJECT}, 'OBJECT', ${permission})`;
}

/** How many columns of a relation the account may do something with. An aggregate mixes no column of its own with one from outside. */
function MayDoOver(permission: Sql): Sql {
  const may = sql`HAS_PERMS_BY_NAME(${OBJECT}, 'OBJECT', ${permission}, QUOTENAME(c.name), 'COLUMN')`;
  return sql`(SELECT SUM(a.may) FROM sys.columns AS c CROSS APPLY (SELECT ${may} AS may) AS a WHERE c.object_id = o.object_id)`;
}

/** What the account may do with a relation, however the privileges reached it, as {@link ParseAccess} reads it. */
const ACCESS = sql`s.name AS rel_schema, o.name AS rel_name,
    (SELECT COUNT(*) FROM sys.columns AS c WHERE c.object_id = o.object_id) AS rel_columns,
    ${MayDoOver(sql`'SELECT'`)} AS can_select, ${MayDoOver(sql`'UPDATE'`)} AS can_update,
    ${MayDo(sql`'INSERT'`)} AS can_insert, ${MayDo(sql`'DELETE'`)} AS can_delete`;

/** The relations the account may see that `filter` keeps. The catalog shows it no other. */
function Visible(filter: Sql): Sql {
  return sql`FROM sys.objects AS o JOIN sys.schemas AS s ON s.schema_id = o.schema_id
    WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0 AND ${filter}`;
}

function InSchemas(schemas: readonly string[] | undefined): Sql {
  return schemas ? sql`s.name IN ${Names(schemas)}` : sql`1 = 1`;
}

/** A table is filed under its heap or its clustered index, a partition of either at a time. */
const ROWS_KEPT = sql`FROM sys.partitions AS p WHERE p.object_id = o.object_id AND p.index_id IN (0, 1)`;

const RELATION_KIND = sql`CASE WHEN o.type = 'V' THEN 'view'
      WHEN EXISTS (SELECT 1 FROM sys.tables AS t WHERE t.object_id = o.object_id AND t.is_external = 1) THEN 'external'
      WHEN EXISTS (SELECT 1 ${ROWS_KEPT} AND p.partition_number > 1) THEN 'partitioned' ELSE 'table' END`;

function CommentOn(object: Sql, column: Sql): Sql {
  return sql`(SELECT CONVERT(nvarchar(4000), e.value) FROM sys.extended_properties AS e WHERE e.class = 1 AND e.major_id = ${object} AND e.minor_id = ${column} AND e.name = N'MS_Description')`;
}

function Relations(filter: Sql): Sql {
  return sql`SELECT ${ACCESS}, ${RELATION_KIND} AS rel_kind,
    CASE WHEN o.type = 'U' THEN (SELECT SUM(p.rows) ${ROWS_KEPT}) END AS rel_rows,
    ${CommentOn(sql`o.object_id`, sql`0`)} AS rel_comment
  ${Visible(filter)}
  ORDER BY s.name, o.name`;
}

/**
 * The relations that hold the names, as `r`, each beside the place of its name in the list, as `w`.
 * The names compare as the catalog's own do, and are bound as one argument, so the server plans the
 * same text once for any number of relations. A list of one names its relation outright: the server
 * reckons a list to hold many rows, and reads the indexes of the whole database for it.
 */
function Named(relations: readonly NamedRelation[]): Sql {
  if (relations.length === 1) {
    const [{ schema, name }] = relations;
    return sql`(SELECT 0 AS place) AS w JOIN sys.objects AS r ON r.object_id =
      (SELECT o.object_id FROM sys.objects AS o JOIN sys.schemas AS s ON s.schema_id = o.schema_id WHERE s.name = ${param(schema)} AND o.name = ${param(name)} AND o.type IN ('U', 'V'))`;
  }
  const names = relations.map(({ schema, name }, place) => [
    place,
    schema,
    name,
  ]);
  return sql`OPENJSON(${param(JSON.stringify(names))}) WITH (place int '$[0]', namespace nvarchar(128) '$[1]', name nvarchar(128) '$[2]') AS w
    JOIN sys.schemas AS rs ON rs.name = w.namespace COLLATE CATALOG_DEFAULT
    JOIN sys.objects AS r ON r.schema_id = rs.schema_id AND r.name = w.name COLLATE CATALOG_DEFAULT AND r.type IN ('U', 'V')`;
}

function OptionalText(row: Row, column: string): string | null {
  const cell = row.get(column);
  return cell === null || cell === undefined ? null : String(cell);
}

function Text(row: Row, column: string): string {
  return OptionalText(row, column) ?? "";
}

function Flag(row: Row, column: string): boolean {
  return Number(row.get(column)) === 1;
}

function List(row: Row, column: string): string[] {
  const names: unknown = JSON.parse(OptionalText(row, column) ?? "[]");
  return Array.isArray(names) ? names.filter(IsString) : [];
}

function ParseAccess(row: Row): RelationAccess {
  const columns = Number(row.get("rel_columns"));
  const readable = Number(row.get("can_select"));
  const isReadable = columns > 0 && readable === columns;
  return {
    schema: Text(row, "rel_schema"),
    name: Text(row, "rel_name"),
    readable: isReadable,
    someColumns: readable > 0,
    insert: isReadable && Flag(row, "can_insert"),
    update: isReadable && Number(row.get("can_update")) === columns,
    delete: Flag(row, "can_delete"),
  };
}

function ParseRelation(row: Row): RelationRow {
  const rows = OptionalText(row, "rel_rows");
  return {
    ...ParseAccess(row),
    kind: KINDS.get(Text(row, "rel_kind")) ?? "table",
    counted:
      rows === null ? undefined : { rows: Number(rows), source: "live-tuples" },
    comment: OptionalText(row, "rel_comment"),
  };
}

const WIDE_TEXT = /^n(?:var)?char$/;
const SIZED = /^(?:n?(?:var)?char|(?:var)?binary)$/;
const SCALED = /^(?:decimal|numeric)$/;
const FRACTIONAL = /^(?:datetime2|datetimeoffset|time)$/;

/** A type with the length, the precision or the fraction it was declared with. */
function NativeType(dataType: string, row: Row): string {
  if (SIZED.test(dataType)) {
    const bytes = Number(row.get("max_length"));
    const units = WIDE_TEXT.test(dataType) ? bytes / 2 : bytes;
    return `${dataType}(${bytes === -1 ? "max" : units})`;
  }
  if (SCALED.test(dataType)) {
    return `${dataType}(${Text(row, "precision")},${Text(row, "scale")})`;
  }
  return FRACTIONAL.test(dataType)
    ? `${dataType}(${Text(row, "scale")})`
    : dataType;
}

function ParseColumn(row: Row): CatalogColumn {
  const dataType = Text(row, "data_type").toLowerCase();
  const collation = OptionalText(row, "collation");
  return {
    name: Text(row, "name"),
    native: NativeType(dataType, row),
    dataType,
    typeSchema: null,
    compared: [dataType, collation].filter(IsString).join(" "),
    element: null,
    notNull: !Flag(row, "nullable"),
    hasDefault: Flag(row, "has_default"),
    defaultExpression: OptionalText(row, "default_value"),
    generated: Flag(row, "generated"),
    identity: Flag(row, "is_identity") ? "always" : null,
    comment: OptionalText(row, "comment"),
    enumLabels: null,
    charset: null,
    collation,
  };
}

function ParseIndexes(rows: readonly Row[]): CatalogIndex[] {
  return rows.map((row) => ({
    name: Text(row, "name"),
    primary: Flag(row, "is_primary"),
    unique: Flag(row, "is_unique"),
    total: Flag(row, "total"),
    serves: Flag(row, "is_tree") && Flag(row, "total"),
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

/** The columns on one side of a foreign key, in key order. */
function KeySide(object: Sql, column: Sql): Sql {
  return NameList(
    sql`SELECT COL_NAME(k.${object}, k.${column}) AS n, k.constraint_column_id AS o FROM sys.foreign_key_columns AS k WHERE k.constraint_object_id = f.object_id`,
  );
}

function QualifiedNameOf(object: Sql): Sql {
  return sql`OBJECT_SCHEMA_NAME(${object}) + N'.' + OBJECT_NAME(${object})`;
}

/** The columns a check holds to JSON, which the server writes back in one form whatever its author wrote. */
const IS_JSON = /\bisjson\(\[((?:[^\]]|\]\])+)\]\)\s*(?:=\(1\)|>\(0\))/gi;

/** The catalog views of the connected database, which show an account what it holds a permission on. */
export const EXTERNAL_CATALOG: ExternalCatalogSyntax = {
  relations: (schemas) => Relations(InSchemas(schemas)),
  namedRelations: (names) =>
    Relations(sql`(s.name + N'.' + o.name) IN ${Names(names)}`),
  parseRelation: ParseRelation,
  access: (schemas) => sql`SELECT ${ACCESS} ${Visible(InSchemas(schemas))}`,
  parseAccess: ParseAccess,
  columns: (relations) =>
    sql`SELECT w.place AS place, c.name AS name, CASE WHEN t.is_assembly_type = 1 THEN t.name ELSE COALESCE(TYPE_NAME(c.system_type_id), t.name) END AS data_type,
      c.max_length AS max_length, c.precision AS precision, c.scale AS scale, c.collation_name AS collation,
      c.is_nullable AS nullable, c.is_identity AS is_identity,
      CASE WHEN c.default_object_id <> 0 THEN 1 ELSE 0 END AS has_default, d.definition AS default_value,
      CASE WHEN c.is_computed = 1 OR c.generated_always_type > 0 OR TYPE_NAME(c.system_type_id) = 'timestamp' THEN 1 ELSE 0 END AS generated,
      ${CommentOn(sql`c.object_id`, sql`c.column_id`)} AS comment
    FROM ${Named(relations)}
    JOIN sys.columns AS c ON c.object_id = r.object_id
    JOIN sys.types AS t ON t.user_type_id = c.user_type_id
    LEFT JOIN sys.default_constraints AS d ON d.object_id = c.default_object_id
    ORDER BY w.place, c.column_id`,
  parseColumn: ParseColumn,
  jsonColumns: {
    read: (relations) =>
      sql`SELECT w.place AS place, k.definition AS definition FROM ${Named(relations)}
        JOIN sys.check_constraints AS k ON k.parent_object_id = r.object_id AND k.is_disabled = 0`,
    parse: (rows) =>
      new Set(
        rows.flatMap((row) =>
          [...Text(row, "definition").matchAll(IS_JSON)].map(([, name]) =>
            name.replaceAll("]]", "]"),
          ),
        ),
      ),
  },
  indexes: (relations) =>
    sql`SELECT w.place AS place, i.name AS name, i.is_primary_key AS is_primary, i.is_unique AS is_unique,
      CASE WHEN i.type IN (1, 2) THEN 1 ELSE 0 END AS is_tree,
      CASE WHEN i.has_filter = 0 AND i.is_disabled = 0 AND i.is_hypothetical = 0 THEN 1 ELSE 0 END AS total,
      CASE WHEN EXISTS (SELECT 1 FROM sys.index_columns AS k JOIN sys.columns AS c ON c.object_id = k.object_id AND c.column_id = k.column_id
        WHERE k.object_id = i.object_id AND k.index_id = i.index_id AND k.key_ordinal > 0 AND c.is_nullable = 1) THEN 0 ELSE 1 END AS not_null,
      ${NameList(sql`SELECT COL_NAME(k.object_id, k.column_id) AS n, k.key_ordinal AS o FROM sys.index_columns AS k WHERE k.object_id = i.object_id AND k.index_id = i.index_id AND k.key_ordinal > 0`)} AS column_names
    FROM ${Named(relations)} JOIN sys.indexes AS i ON i.object_id = r.object_id AND i.type > 0 ORDER BY w.place, i.name`,
  parseIndexes: ParseIndexes,
  references: (relations) =>
    sql`SELECT w.place AS place, f.name AS name,
      ${QualifiedNameOf(sql`f.parent_object_id`)} AS from_relation, ${KeySide(sql`parent_object_id`, sql`parent_column_id`)} AS from_columns,
      ${QualifiedNameOf(sql`f.referenced_object_id`)} AS to_relation, ${KeySide(sql`referenced_object_id`, sql`referenced_column_id`)} AS to_columns
    FROM ${Named(relations)} JOIN sys.foreign_keys AS f ON r.object_id IN (f.parent_object_id, f.referenced_object_id) ORDER BY w.place, f.name`,
  parseReferences: ParseReferences,
  info: () =>
    sql`SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)) AS version, DB_NAME() AS name, USER_NAME() AS role`,
  parseInfo: (row) => ({
    version: Text(row, "version"),
    database: Text(row, "name"),
    role: Text(row, "role"),
  }),
  /** The server answers a plan to an account that may ask for one, and in a batch of its own, so a view has no estimate. */
  plannedRows: () => sql`SELECT NULL AS planned`,
  parsePlannedRows: () => null,
};
