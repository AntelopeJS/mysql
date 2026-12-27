import type { DdlFailure, DdlSyntax, InstancesTable } from "../ddl";
import { type TableName, TableReference } from "../names";
import { HidesValue, MoveValues, type OverflowRead } from "../overflow-moves";
import { type Sql, ident, join, lit, param, sql } from "../../statement";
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
import { Unlogged } from "./capture";
import { CodeOf, IsBusy } from "./errors";
import { KeysOf } from "./indexes";
import { CREATE_MARKS, Mark, UnmarkAll } from "./marks";
import { JSON_SYNTAX } from "./sql-json";
import { PhysicalType } from "./sql-types";
import {
  IndexStatistic,
  PrimaryKeyStatistic,
  WithStatistics,
} from "./statistics";

const COMMA = sql`, `;
const NOTHING = sql`SELECT 1`;
const FREE = sql`SELECT 1 AS acquired`;

/** What a column is named while a column of its declared type takes its values and its name. */
const RETYPED_PREFIX = "__was_";

function ColumnDefinition(column: ColumnPlan): Sql {
  const name = ident(column.name);
  switch (column.role) {
    case "id":
      return sql`${name} text NOT NULL`;
    case "instance":
      return sql`${name} text NOT NULL DEFAULT ''`;
    case "extra":
      return sql`${name} json_text NOT NULL DEFAULT '{}'`;
    case "declared":
      return sql`${name} ${PhysicalType(column.type)}`;
  }
}

function CreateTable(plan: TablePlan, comment: string): readonly Sql[] {
  const definitions = [
    ...plan.columns.map(ColumnDefinition),
    sql`PRIMARY KEY (${ident(INSTANCE_COLUMN)}, ${ident(ID_COLUMN)})`,
  ];
  const create = sql`CREATE TABLE IF NOT EXISTS ${TableReference(plan)} (${join(definitions, COMMA)})`;
  return [
    ...WithStatistics(plan, PrimaryKeyStatistic(plan), create),
    UnmarkAll(plan),
    ...Mark(plan, comment),
  ];
}

const OVERFLOW: OverflowRead = {
  json: JSON_SYNTAX,
  value: ({ field, type }) => {
    const member = JSON_SYNTAX.member(ident(EXTRA_COLUMN), field);
    return IsJsonBacked(type)
      ? JSON_SYNTAX.present(member)
      : JSON_SYNTAX.as(member, type.kind);
  },
};

/** SQLite keeps the statement that made an index, so the statement carries the signature as a comment. */
function CreateIndex(table: TableName, index: IndexPlan): readonly Sql[] {
  const kind = index.unique ? sql`UNIQUE INDEX` : sql`INDEX`;
  const signature = sql`/* ${lit(encodeURIComponent(index.signature))} */`;
  const keys = index.parts.flatMap((part) => KeysOf(part, index.unique));
  if (!index.unique) {
    keys.push(ident(ID_COLUMN));
  }
  const create = sql`CREATE ${kind} ${ident(index.name)} ON ${TableReference(table)} (${signature} ${join(keys, COMMA)})`;
  return WithStatistics(table, IndexStatistic(index), create);
}

function DropIndex(_table: TableName, name: string): Sql {
  return sql`DROP INDEX IF EXISTS ${ident(name)}`;
}

/**
 * Gives a column its declared type. SQLite changes the type of no column, so one of that type takes
 * its values and its name. What reads the old one, a trigger or an index, follows it to the name it
 * is left under, and goes when the tables phase drops it as a column nothing declares.
 */
function RetypeColumn(
  table: TableName,
  { name, type }: DeclaredColumn,
): readonly Sql[] {
  const target = TableReference(table);
  const kept = `${RETYPED_PREFIX}${name}`;
  const old = ident(kept);
  const was = sql`(SELECT lower(c.type) FROM pragma_table_info(${lit(table.table)}) AS c WHERE c.name = ${lit(kept)})`;
  return [
    sql`ALTER TABLE ${target} RENAME COLUMN ${ident(name)} TO ${old}`,
    sql`ALTER TABLE ${target} ADD COLUMN ${ident(name)} ${PhysicalType(type)}`,
    sql`UPDATE ${target} SET ${ident(name)} = ajs_retype(${old}, ${was}, ${lit(type.kind)})`,
  ];
}

function CreateInstances(registry: InstancesTable): Sql {
  const key = sql`${ident(registry.schema)}, ${ident(registry.instance)}`;
  return sql`CREATE TABLE IF NOT EXISTS ${TableReference(registry)} (${ident(registry.schema)} text NOT NULL, ${ident(registry.instance)} text NOT NULL, ${ident(registry.created)} text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), PRIMARY KEY (${key}))`;
}

const PRESENT = /already exists$/;
const DUPLICATE_COLUMN = /^duplicate column name/;
const ABSENT = /^no such (?:index|column|trigger)/;

function FailureOf(error: Error): DdlFailure {
  if (CodeOf(error) === undefined) {
    return "broken";
  }
  if (IsBusy(error)) {
    return "lockTimeout";
  }
  if (PRESENT.test(error.message) || DUPLICATE_COLUMN.test(error.message)) {
    return "present";
  }
  return ABSENT.test(error.message) ? "absent" : "refused";
}

/**
 * DDL that rolls back with its transaction. The transaction holds the write lock of the whole
 * database, so nothing else has to be locked, and an index is built in one statement that every
 * other write waits for.
 */
export const DDL: DdlSyntax = {
  transactional: {
    lock: () => NOTHING,
    claim: () => FREE,
    hold: () => NOTHING,
    release: () => NOTHING,
    moveValues: (table, column, moved) =>
      Unlogged([MoveValues(OVERFLOW, table, column, moved)]),
  },
  owns: (comment, observed) =>
    observed.kind === "table" &&
    observed.columns.some((column) => column.name === ID_COLUMN) &&
    ["", comment].includes(observed.comment),
  adopt: Mark,
  createTable: CreateTable,
  addColumn: (table, column) => [
    sql`ALTER TABLE ${TableReference(table)} ADD COLUMN ${ColumnDefinition(column)}`,
    ...(column.role === "declared"
      ? Unlogged([MoveValues(OVERFLOW, table, column, "held")])
      : []),
  ],
  modifyColumn: RetypeColumn,
  markColumn: (table, { name }, comment) => Mark(table, comment, name),
  hidesValue: (table, column) => HidesValue(OVERFLOW, table, column),
  dropColumns: (table, columns, indexes) => [
    ...indexes.map((name) => DropIndex(table, name)),
    ...columns.map(
      (name) =>
        sql`ALTER TABLE ${TableReference(table)} DROP COLUMN ${ident(name)}`,
    ),
  ],
  addIndex: CreateIndex,
  swapIndex: (table, index) => [
    DropIndex(table, index.name),
    ...CreateIndex(table, index),
  ],
  dropIndex: DropIndex,
  lockWait: () => NOTHING,
  createInstances: CreateInstances,
  createMarks: CREATE_MARKS,
  recordInstance: (registry, schema, instance) => {
    const key = sql`${ident(registry.schema)}, ${ident(registry.instance)}`;
    return sql`INSERT INTO ${TableReference(registry)} (${key}) VALUES (${param(schema)}, ${param(instance)}) ON CONFLICT (${key}) DO NOTHING`;
  },
  failure: FailureOf,
};
