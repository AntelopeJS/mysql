import type { DdlFailure, DdlSyntax, InstancesTable } from "../ddl";
import { type TableName, TableReference } from "../names";
import { HidesValue, MoveValues, type OverflowRead } from "../overflow-moves";
import { type Sql, ident, int, join, lit, param, sql } from "../../statement";
import type {
  ColumnPlan,
  DeclaredColumn,
  IndexPlan,
  TablePlan,
} from "../../implementations/database/plan";
import { IsJsonBacked } from "../../implementations/database/types";
import {
  EXTRA_COLUMN,
  ID_COLUMN,
  INSTANCE_COLUMN,
} from "../../implementations/database/utils";
import {
  DEADLOCK_DETECTED,
  LOCK_NOT_AVAILABLE,
  QUERY_CANCELED,
  UNIQUE_VIOLATION,
} from "./errors";
import { INDEXES, KeyOf } from "./indexes";
import { NAMES } from "./names";
import { IsDisconnect, ServerErrorOf } from "./server-error";
import { LockKey, LockName } from "./session";
import { JSON_SYNTAX } from "./sql-json";
import { PhysicalType } from "./sql-types";

const COMMA = sql`, `;
const TABLE_LOCK = "table";
const CATALOG_SCHEMA = "pg_catalog";

const FAILURES: ReadonlyMap<string, DdlFailure> = new Map([
  ["42P06", "present"],
  ["42P07", "present"],
  ["42710", "present"],
  [LOCK_NOT_AVAILABLE, "lockTimeout"],
  [DEADLOCK_DETECTED, "lockTimeout"],
  [QUERY_CANCELED, "interrupted"],
]);

/** The statement that names an index, in the schema of the table it is built on. */
function IndexReference({ namespace }: TableName, name: string): Sql {
  return TableReference({ namespace, table: name });
}

/** The advisory lock of one table: DDL and an index build of the table never run at once. */
function TableLock(table: TableName): Sql {
  const name = [table.namespace ?? "", table.table]
    .map((part) => `"${part.replaceAll('"', '""')}"`)
    .join(".");
  return LockKey(LockName(TABLE_LOCK, name));
}

function ColumnDefinition(column: ColumnPlan): Sql {
  const name = ident(column.name);
  switch (column.role) {
    case "id":
      return sql`${name} text NOT NULL`;
    case "instance":
      return sql`${name} text NOT NULL DEFAULT ''`;
    case "extra":
      return sql`${name} jsonb NOT NULL DEFAULT '{}'::jsonb`;
    case "declared":
      return sql`${name} ${PhysicalType(column.type)}`;
  }
}

function CreateTable(plan: TablePlan): Sql {
  const definitions = [
    ...plan.columns.map(ColumnDefinition),
    sql`PRIMARY KEY (${ident(INSTANCE_COLUMN)}, ${ident(ID_COLUMN)})`,
  ];
  return sql`CREATE TABLE IF NOT EXISTS ${TableReference(plan)} (${join(definitions, COMMA)})`;
}

const OVERFLOW: OverflowRead = {
  json: JSON_SYNTAX,
  value: ({ field, type }) => {
    const stored = JSON_SYNTAX.present(
      JSON_SYNTAX.member(ident(EXTRA_COLUMN), field),
    );
    return IsJsonBacked(type) ? stored : JSON_SYNTAX.as(stored, type.kind);
  },
};

function MarkColumn(
  table: TableName,
  { name }: Pick<DeclaredColumn, "name">,
  comment: string,
): readonly Sql[] {
  return [
    sql`COMMENT ON COLUMN ${TableReference(table)}.${ident(name)} IS ${lit(comment)}`,
  ];
}

/** Builds an index without blocking writes, and signs it in a comment once it is built. */
function CreateIndex(
  table: TableName,
  index: IndexPlan,
  name = index.name,
): readonly Sql[] {
  const isElementWise = index.parts.some((part) => part.kind === "elements");
  const kind = index.unique ? sql`UNIQUE INDEX` : sql`INDEX`;
  const method = ident(isElementWise ? INDEXES.elements.method : "btree");
  return [
    sql`CREATE ${kind} CONCURRENTLY ${ident(name)} ON ${TableReference(table)} USING ${method} (${join(index.parts.map(KeyOf), COMMA)})`,
    sql`COMMENT ON INDEX ${IndexReference(table, name)} IS ${lit(index.signature)}`,
  ];
}

function DropIndex(table: TableName, name: string): Sql {
  return sql`DROP INDEX CONCURRENTLY IF EXISTS ${IndexReference(table, name)}`;
}

function RenameIndex(table: TableName, from: string, to: string): Sql {
  return sql`ALTER INDEX ${IndexReference(table, from)} RENAME TO ${ident(to)}`;
}

/** Builds the replacement beside the index it replaces, which serves reads until it is swapped in. */
function SwapIndex(table: TableName, index: IndexPlan): readonly Sql[] {
  const replacement = NAMES.replacement?.(index.name) ?? index.name;
  return [
    ...CreateIndex(table, index, replacement),
    DropIndex(table, index.name),
    RenameIndex(table, replacement, index.name),
  ];
}

function CreateInstances(registry: InstancesTable): Sql {
  const key = sql`${ident(registry.schema)}, ${ident(registry.instance)}`;
  return sql`CREATE TABLE IF NOT EXISTS ${TableReference(registry)} (${ident(registry.schema)} text NOT NULL, ${ident(registry.instance)} text NOT NULL, ${ident(registry.created)} timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (${key}))`;
}

/**
 * A unique violation means a catalog entry another session created at once only where it names one
 * of the catalog's own keys; elsewhere it is a row a unique index build refused.
 */
function FailureOf(error: Error): DdlFailure {
  const server = ServerErrorOf(error);
  if (!server) {
    return IsDisconnect(error) ? "disconnected" : "broken";
  }
  if (server.state === UNIQUE_VIOLATION) {
    return server.schema === CATALOG_SCHEMA ? "present" : "refused";
  }
  return FAILURES.get(server.state) ?? "refused";
}

/** DDL that rolls back with its transaction, and index builds that run beside writes, outside one. */
export const DDL: DdlSyntax = {
  transactional: {
    lock: (name) => sql`SELECT pg_advisory_xact_lock(${LockKey(name)})::text`,
    claim: (tables) =>
      sql`SELECT (${join(
        tables.map(
          (table) => sql`pg_try_advisory_xact_lock(${TableLock(table)})`,
        ),
        sql` AND `,
      )})::int AS acquired`,
    hold: (table) => sql`SELECT pg_advisory_lock(${TableLock(table)})::text`,
    release: (table) =>
      sql`SELECT pg_advisory_unlock(${TableLock(table)})::text`,
    moveValues: (table, column, moved) => [
      MoveValues(OVERFLOW, table, column, moved),
    ],
  },
  createNamespace: (name) => sql`CREATE SCHEMA IF NOT EXISTS ${ident(name)}`,
  owns: (_comment, observed) =>
    observed.kind === "table" &&
    observed.columns.some((column) => column.name === ID_COLUMN),
  createTable: (plan) => [CreateTable(plan)],
  addColumn: (table, column) => [
    sql`ALTER TABLE ${TableReference(table)} ADD COLUMN IF NOT EXISTS ${ColumnDefinition(column)}`,
    ...(column.role === "declared"
      ? [MoveValues(OVERFLOW, table, column, "held")]
      : []),
  ],
  modifyColumn: (table, { name, type }) => [
    sql`ALTER TABLE ${TableReference(table)} ALTER COLUMN ${ident(name)} TYPE ${PhysicalType(type)} USING (${ident(name)}::text::${PhysicalType(type)})`,
  ],
  markColumn: MarkColumn,
  hidesValue: (table, column) => HidesValue(OVERFLOW, table, column),
  dropColumns: (table, columns) => [
    sql`ALTER TABLE ${TableReference(table)} ${join(
      columns.map((name) => sql`DROP COLUMN ${ident(name)}`),
      COMMA,
    )}`,
  ],
  dropBeforeRetype: (table, indexes) =>
    sql`DROP INDEX IF EXISTS ${join(
      indexes.map((name) => IndexReference(table, name)),
      COMMA,
    )}`,
  addIndex: (table, index) => CreateIndex(table, index),
  swapIndex: SwapIndex,
  dropIndex: DropIndex,
  renameIndex: RenameIndex,
  lockWait: (seconds) =>
    seconds === undefined
      ? sql`RESET statement_timeout`
      : sql`SET statement_timeout = 0`,
  killQuery: (connectionId) =>
    sql`SELECT pg_cancel_backend(${int(connectionId)})`,
  createInstances: CreateInstances,
  recordInstance: (registry, schema, instance) => {
    const key = sql`${ident(registry.schema)}, ${ident(registry.instance)}`;
    return sql`INSERT INTO ${TableReference(registry)} (${key}) VALUES (${param(schema)}, ${param(instance)}) ON CONFLICT (${key}) DO NOTHING`;
  },
  failure: FailureOf,
};
