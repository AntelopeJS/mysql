import type {
  DdlFailure,
  DdlSyntax,
  InstancesTable,
  ObservedIndex,
  RowKey,
} from "../ddl";
import { type TableName, TableReference } from "../names";
import { HidesValue, MoveValues, type OverflowRead } from "../overflow-moves";
import { type Sql, ident, int, join, lit, param, sql } from "../../statement";
import { MAX_IDENTIFIER_CHARS } from "./spelling";
import {
  type KeyColumn,
  KeyColumnsOf,
  type KeyPart,
} from "../../implementations/database/paths";
import type {
  ColumnPlan,
  DeclaredColumn,
  IndexPlan,
  TablePlan,
} from "../../implementations/database/plan";
import type { SqlType } from "../../implementations/database/types";
import {
  EXTRA_COLUMN,
  ID_COLUMN,
  INSTANCE_COLUMN,
  MAX_INSTANCE_ID_CHARS,
} from "../../implementations/database/utils";
import type { SqlSyntax } from "../types";
import { MOVING } from "./capture";
import type { Flavour } from "./flavour";
import { UnplannedExpression } from "./indexes";
import type { FamilyJson } from "./sql-json";

/** The family's expressions, its key columns' included. */
export interface FamilySql extends SqlSyntax {
  readonly json: FamilyJson;
}

/** What the statements of this module are written with. */
interface Engine {
  readonly flavour: Flavour;
  readonly sql: FamilySql;
}

/**
 * The widest element a multi-valued index holds, in characters: the largest `CHAR(N) ARRAY` the
 * server accepts. A longer element fails its write, as an index entry over the key limit would.
 */
const ELEMENT_CHARS = 512;

/** An ISO-8601 UTC instant as `Date.prototype.toJSON` writes one, every field in its range. */
const ISO_INSTANT =
  "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\\.[0-9]{1,6})?Z$";

const FAILURES = new Map<number, DdlFailure>([
  [1050, "present"],
  [1060, "present"],
  [1061, "present"],
  [1091, "absent"],
  [1205, "lockTimeout"],
  [1213, "lockTimeout"],
  [1317, "interrupted"],
  [1053, "disconnected"],
  [1927, "disconnected"],
]);

const ROW_KEY = sql`${ident(INSTANCE_COLUMN)}, ${ident(ID_COLUMN)}`;

/**
 * Whether the JSON value is of one of `types`. The type name is compared as bytes: `JSON_TYPE`
 * answers in `utf8mb4_bin`, which a literal in the session's collation cannot be compared with.
 */
function JsonTypeIn(value: Sql, types: Sql): Sql {
  return sql`CAST(JSON_TYPE(${value}) AS BINARY) IN (${types})`;
}

/** The JSON string at `value` as text; NULL for any other JSON type. */
function StringOf(value: Sql): Sql {
  return sql`IF(${JsonTypeIn(value, sql`'STRING'`)}, JSON_UNQUOTE(${value}), NULL)`;
}

/** The JSON number at `value`; NULL for any other JSON type. */
function NumberOf(value: Sql): Sql {
  const numbers = sql`'INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL'`;
  return sql`IF(${JsonTypeIn(value, numbers)}, CAST(${value} AS DOUBLE), NULL)`;
}

/** The JSON boolean at `value` as 1 or 0; NULL for any other JSON type. */
function BooleanOf(engine: Engine, value: Sql): Sql {
  return sql`IF(${JsonTypeIn(value, sql`'BOOLEAN'`)}, ${value} = ${engine.flavour.json(lit("true"))}, NULL)`;
}

/**
 * The instant an ISO-8601 UTC JSON string at `value` names; NULL for anything else. Each check is
 * its own `IF`, which evaluates only the branch it takes: a strict-mode `UPDATE` fails outright on a
 * date function given a day its month does not have, such as February 30.
 */
function InstantOf(engine: Engine, value: Sql): Sql {
  const text = sql`(JSON_UNQUOTE(${value}) COLLATE ${lit(engine.flavour.binaryCollation)})`;
  const day = sql`CAST(SUBSTRING(${text}, 9, 2) AS UNSIGNED)`;
  const lastDay = sql`DAYOFMONTH(LAST_DAY(CONCAT(SUBSTRING(${text}, 1, 8), '01')))`;
  const instant = sql`CAST(REPLACE(REPLACE(${text}, 'T', ' '), 'Z', '') AS DATETIME(6))`;
  const valid = sql`IF(${day} <= ${lastDay}, ${instant}, NULL)`;
  const written = sql`IF(${text} REGEXP ${lit(ISO_INSTANT)}, ${valid}, NULL)`;
  return sql`IF(${JsonTypeIn(value, sql`'STRING'`)}, ${written}, NULL)`;
}

/** Any JSON value but JSON null, which stays in `_extra` so it keeps reading as an explicit null. */
function DocumentOf(value: Sql): Sql {
  return sql`IF(${JsonTypeIn(value, sql`'NULL'`)}, NULL, ${value})`;
}

/** How a JSON value becomes a value of each declared type, NULL where it cannot. */
const REPRESENTATIONS: Record<
  SqlType["kind"],
  (engine: Engine, value: Sql) => Sql
> = {
  text: (_, value) => StringOf(value),
  float: (_, value) => NumberOf(value),
  bool: BooleanOf,
  timestamp: InstantOf,
  json: (_, value) => DocumentOf(value),
  array: (_, value) => DocumentOf(value),
};

function KeyType(key: KeyColumn): Sql {
  switch (key.read) {
    case "double":
    case "ranked-number":
      return sql`DOUBLE`;
    case "bool":
      return sql`TINYINT(1)`;
    default:
      return sql`VARCHAR(${int(key.fit.width)})`;
  }
}

/**
 * What a key column holds, as the generation expression the server evaluates per row. Its read is
 * the member the compiler reads the same value through, so the two cannot drift apart.
 *
 * The expression is not part of the column's signature, which names only what the column holds, so
 * a column whose expression reads the same path another way, one key at a time, is kept: it holds
 * the same value on every row.
 */
function KeyExpression(engine: Engine, key: KeyColumn): Sql {
  const { json, scalar } = engine.sql;
  const source = json.member(ident(key.source), ...key.path);
  const value = json.keyColumns.held(key.read, source);
  return "fit" in key && key.fit.kind === "prefix"
    ? scalar.left(value, key.fit.width)
    : value;
}

function KeyColumnDefinition(engine: Engine, key: KeyColumn): Sql {
  return sql`${ident(key.name)} ${KeyType(key)} GENERATED ALWAYS AS (${KeyExpression(engine, key)}) VIRTUAL COMMENT ${lit(key.definition)}`;
}

function DeclaredDefinition(
  engine: Engine,
  column: DeclaredColumn,
  comment: string,
): Sql {
  return sql`${ident(column.name)} ${engine.sql.physical(column.type)} NULL COMMENT ${lit(comment)}`;
}

function ColumnDefinition(
  engine: Engine,
  column: ColumnPlan,
  comment: string,
): Sql {
  switch (column.role) {
    case "id":
    case "instance":
      return sql`${ident(column.name)} VARCHAR(${int(column.chars)}) NOT NULL`;
    case "extra":
      return sql`${ident(column.name)} ${engine.flavour.jsonType} NOT NULL DEFAULT (JSON_OBJECT())`;
    case "declared":
      return DeclaredDefinition(engine, column, comment);
  }
}

function IndexPart(engine: Engine, part: KeyPart): Sql {
  switch (part.kind) {
    case "instance":
    case "stored":
      return ident(part.column);
    case "key":
    case "value":
      return join(
        KeyColumnsOf(part).map((key) => ident(key.name)),
        sql`, `,
      );
    case "elements":
      return sql`(CAST(${engine.sql.json.indexedElements(ident(part.column))} AS CHAR(${int(ELEMENT_CHARS)}) ARRAY))`;
    case "expression":
      throw UnplannedExpression(part.field);
  }
}

function IsMultiValued(index: IndexPlan): boolean {
  return index.parts.some((part) => part.kind === "elements");
}

function IndexDefinition(engine: Engine, index: IndexPlan): Sql {
  const kind = index.unique ? sql`UNIQUE INDEX` : sql`INDEX`;
  const parts = join(
    index.parts.map((part) => IndexPart(engine, part)),
    sql`, `,
  );
  return sql`${kind} ${ident(index.name)} (${parts}) COMMENT ${lit(index.signature)}`;
}

/**
 * Writes keep flowing while a btree index builds. A multi-valued index cannot be built that way on
 * MySQL 8.4 or 9.7, which answer 1846 to `LOCK=NONE`; it blocks writes while it builds instead.
 */
function Online(index: IndexPlan): Sql {
  return IsMultiValued(index)
    ? sql`LOCK=SHARED`
    : sql`ALGORITHM=INPLACE, LOCK=NONE`;
}

function TableOptions(engine: Engine): Sql {
  return sql`ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARSET=utf8mb4 COLLATE=${lit(engine.flavour.binaryCollation)}`;
}

/** The two halves of each character past U+FFFF, which a comment holds as `?` on MySQL, and not at all on MariaDB. */
const SURROGATES = /[\uD800-\uDFFF]/g;

/** An ownership comment, which is JSON, with those characters as escapes. */
function Commentable(comment: string): string {
  return comment.replaceAll(
    SURROGATES,
    (half) => `\\u${half.charCodeAt(0).toString(16)}`,
  );
}

function CreateTable(engine: Engine, plan: TablePlan, comment: string): Sql {
  const definitions = [
    ...plan.columns.map((column) => ColumnDefinition(engine, column, "")),
    ...plan.keyColumns.map((key) => KeyColumnDefinition(engine, key)),
    sql`PRIMARY KEY (${ROW_KEY})`,
    ...plan.indexes.map((index) => IndexDefinition(engine, index)),
  ];
  return sql`CREATE TABLE ${TableReference(plan)} (${join(definitions, sql`, `)}) ${TableOptions(engine)} COMMENT=${lit(Commentable(comment))}`;
}

/** Rows strictly after `after` in key order; every row when there is none. */
function After(after: RowKey | undefined): Sql {
  if (!after) {
    return sql`TRUE`;
  }
  const instance = ident(INSTANCE_COLUMN);
  return sql`(${instance} > ${param(after.instance)} OR (${instance} = ${param(after.instance)} AND ${ident(ID_COLUMN)} > ${param(after.id)}))`;
}

/** Rows up to `through` in key order, inclusive; every row when there is none. */
function Through(through: RowKey | undefined): Sql {
  if (!through) {
    return sql`TRUE`;
  }
  const instance = ident(INSTANCE_COLUMN);
  return sql`(${instance} < ${param(through.instance)} OR (${instance} = ${param(through.instance)} AND ${ident(ID_COLUMN)} <= ${param(through.id)}))`;
}

function BackfillBound(
  table: TableName,
  after: RowKey | undefined,
  rows: number,
): Sql {
  return sql`SELECT ${ident(INSTANCE_COLUMN)} AS instance, ${ident(ID_COLUMN)} AS id FROM ${TableReference(table)} WHERE ${After(after)} ORDER BY ${ROW_KEY} LIMIT 1 OFFSET ${int(rows - 1)}`;
}

function OverflowOf(engine: Engine): OverflowRead {
  const { json } = engine.sql;
  return {
    json,
    value: ({ field, type }) =>
      REPRESENTATIONS[type.kind](
        engine,
        json.member(ident(EXTRA_COLUMN), field),
      ),
  };
}

/**
 * Whether an index keys on an expression, as one over the elements of a list does. The server drops
 * the hidden column of such an index in place only where the statement adds no other.
 */
function KeysOnExpression({ columns }: ObservedIndex): boolean {
  return columns.includes(undefined);
}

function DropIndex(table: TableName, name: string): Sql {
  return sql`ALTER TABLE ${TableReference(table)} DROP INDEX ${ident(name)}, ALGORITHM=INPLACE, LOCK=NONE`;
}

function DropColumns(
  table: TableName,
  columns: readonly string[],
  indexes: readonly string[],
): Sql {
  const drops = [
    ...indexes.map((name) => sql`DROP INDEX ${ident(name)}`),
    ...columns.map((name) => sql`DROP COLUMN ${ident(name)}`),
  ];
  return sql`ALTER TABLE ${TableReference(table)} ${join(drops, sql`, `)}`;
}

function CreateInstances(engine: Engine, registry: InstancesTable): Sql {
  const schema = ident(registry.schema);
  const instance = ident(registry.instance);
  const columns = [
    sql`${schema} VARCHAR(${int(MAX_IDENTIFIER_CHARS)}) NOT NULL`,
    sql`${instance} VARCHAR(${int(MAX_INSTANCE_ID_CHARS)}) NOT NULL`,
    sql`${ident(registry.created)} DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)`,
    sql`PRIMARY KEY (${schema}, ${instance})`,
  ];
  return sql`CREATE TABLE IF NOT EXISTS ${TableReference(registry)} (${join(columns, sql`, `)}) ${TableOptions(engine)}`;
}

/** A server error has a positive `errno`; a driver error that ended the connection is `fatal`. */
function Failure(error: Error): DdlFailure {
  if ("fatal" in error && error.fatal === true) {
    return "disconnected";
  }
  const errno = "errno" in error ? Number(error.errno) : 0;
  if (!Number.isInteger(errno) || errno <= 0) {
    return "broken";
  }
  return FAILURES.get(errno) ?? "refused";
}

export function DdlOf(flavour: Flavour, syntax: FamilySql): DdlSyntax {
  const engine: Engine = { flavour, sql: syntax };
  const overflow = OverflowOf(engine);
  const restate: DdlSyntax["markColumn"] = (table, column, comment) => [
    sql`ALTER TABLE ${TableReference(table)} MODIFY COLUMN ${DeclaredDefinition(engine, column, comment)}`,
  ];
  return {
    owns: (comment, observed) =>
      observed.kind === "table" && observed.comment === Commentable(comment),
    createTable: (plan, comment) => [CreateTable(engine, plan, comment)],
    addColumn: (table, column, comment) => [
      sql`ALTER TABLE ${TableReference(table)} ADD COLUMN ${ColumnDefinition(engine, column, comment)}`,
    ],
    modifyColumn: restate,
    markColumn: restate,
    hidesValue: (table, column) => HidesValue(overflow, table, column),
    addKeyColumn: (table, key) =>
      sql`ALTER TABLE ${TableReference(table)} ADD COLUMN ${KeyColumnDefinition(engine, key)}`,
    dropColumns: (table, columns, indexes) => [
      DropColumns(table, columns, indexes),
    ],
    addIndex: (table, index) => [
      sql`ALTER TABLE ${TableReference(table)} ADD ${IndexDefinition(engine, index)}, ${Online(index)}`,
    ],
    dropBeforeRetype: (table, indexes) => DropColumns(table, [], indexes),
    swapIndex: (table, index, replaced) => {
      const added = sql`ADD ${IndexDefinition(engine, index)}, ${Online(index)}`;
      const swapped = sql`ALTER TABLE ${TableReference(table)} DROP INDEX ${ident(index.name)}, ${added}`;
      return KeysOnExpression(replaced)
        ? [
            DropIndex(table, index.name),
            sql`ALTER TABLE ${TableReference(table)} ${added}`,
          ]
        : [swapped];
    },
    dropIndex: DropIndex,
    backfill: {
      begin: sql`SET ${MOVING} = 1`,
      end: sql`SET ${MOVING} = NULL`,
      bound: BackfillBound,
      chunk: (table, column, moved, after, through) =>
        MoveValues(
          overflow,
          table,
          column,
          moved,
          sql` AND ${After(after)} AND ${Through(through)}`,
        ),
    },
    lockWait: (seconds) =>
      seconds === undefined
        ? sql`SET SESSION lock_wait_timeout = DEFAULT`
        : sql`SET SESSION lock_wait_timeout = ${int(seconds)}`,
    killQuery: (connectionId) => sql`KILL QUERY ${int(connectionId)}`,
    createInstances: (registry) => CreateInstances(engine, registry),
    recordInstance: (registry, schema, instance) => {
      const key = ident(registry.instance);
      return sql`INSERT INTO ${TableReference(registry)} (${ident(registry.schema)}, ${key}) VALUES (${param(schema)}, ${param(instance)}) ON DUPLICATE KEY UPDATE ${key} = ${key}`;
    },
    failure: Failure,
  };
}
