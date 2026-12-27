import type {
  DdlFailure,
  DdlSyntax,
  InstancesTable,
  RetypedColumn,
} from "../ddl";
import { type TableName, TableReference } from "../names";
import { HidesValue, MoveValues, type OverflowRead } from "../overflow-moves";
import {
  Bind,
  type Sql,
  ident,
  int,
  join,
  lit,
  param,
  sql,
} from "../../statement";
import type { KeyColumn, KeyPart } from "../../implementations/database/paths";
import type {
  ColumnPlan,
  DeclaredColumn,
  IndexPlan,
  TablePlan,
} from "../../implementations/database/plan";
import {
  IsJsonBacked,
  OPAQUE,
  type SqlType,
} from "../../implementations/database/types";
import {
  EXTRA_COLUMN,
  ID_COLUMN,
  INSTANCE_COLUMN,
  MAX_INSTANCE_ID_CHARS,
} from "../../implementations/database/utils";
import { Unlogged } from "./capture";
import {
  DEADLOCK_VICTIM,
  IsStopped,
  LOCK_TIMEOUT,
  ServerNumberOf,
  TooWideFor,
} from "./errors";
import { PartColumns } from "./indexes";
import {
  CreateMissing,
  KeyColumnName,
  NameText,
  SIGNATURE_PROPERTY,
} from "./names";
import { LockName, ReleaseLock, TryLocks, WaitForLock } from "./session";
import { MAX_NAME_CHARS, SPELLING } from "./spelling";
import { JSON_SYNTAX } from "./sql-json";
import { KEY_COLUMNS } from "./sql-key-columns";
import { SCALAR } from "./sql-scalar";
import { InUtc } from "./sql-time";
import { PhysicalType } from "./sql-types";
import { StoredType } from "./stored-types";
import { BINARY, TEXT_END } from "./text";

const COMMA = sql`, `;
const THEN = sql`; `;
const NOTHING = sql`SELECT 1`;
const TABLE_LOCK = "table";
const MS_PER_SECOND = 1000;

/** What a column is named while it takes the values of the one it replaces. */
const RETYPED_PREFIX = "__new_";

/** The errors that say something of the name is there: an index, a column, and any other object. */
const INDEX_PRESENT = 1913;
const COLUMN_PRESENT = 2705;
const OBJECT_PRESENT = 2714;
/** The errors that say there is nothing of the name to drop. */
const OBJECT_ABSENT = 3701;
const COLUMN_ABSENT = 4924;
/** The error that says an object has a property of the name. */
const PROPERTY_PRESENT = 15233;

const FAILURES: ReadonlyMap<number, DdlFailure> = new Map([
  [INDEX_PRESENT, "present"],
  [COLUMN_PRESENT, "present"],
  [OBJECT_PRESENT, "present"],
  [PROPERTY_PRESENT, "present"],
  [OBJECT_ABSENT, "absent"],
  [COLUMN_ABSENT, "absent"],
  [DEADLOCK_VICTIM, "lockTimeout"],
  [LOCK_TIMEOUT, "lockTimeout"],
]);

/** Statements that apply together or not at all: a failed one ends the batch and rolls the others back. */
function Together(statements: readonly Sql[]): Sql {
  const body = join([...statements, sql`COMMIT TRANSACTION`], THEN);
  return sql`BEGIN TRANSACTION; ${body}`;
}

/** What {@link Sign} and the like read the schema of the module's tables from. */
const SCHEMA = sql`DECLARE @schema sysname = SCHEMA_NAME()`;

/** The arguments that name a table of the module to a procedure of extended properties. */
function OfTable({ table }: TableName): Sql {
  return sql`@level0type = N'SCHEMA', @level0name = @schema, @level1type = N'TABLE', @level1name = ${lit(table)}`;
}

/** The signature of a column or an index of a table: what names it, and whether it is there. */
interface MemberSignature {
  readonly named: Sql;
  readonly signed: Sql;
}

function MemberSignatureOf(
  table: TableName,
  kind: "COLUMN" | "INDEX",
  name: string,
): MemberSignature {
  return {
    named: sql`${OfTable(table)}, @level2type = ${lit(kind)}, @level2name = ${lit(name)}`,
    signed: sql`EXISTS (SELECT 1 FROM sys.fn_listextendedproperty(${lit(SIGNATURE_PROPERTY)}, N'SCHEMA', @schema, N'TABLE', ${lit(table.table)}, ${lit(kind)}, ${lit(name)}))`,
  };
}

/** Signs a column or an index of a table, over the signature it had. */
function Sign(
  table: TableName,
  kind: "COLUMN" | "INDEX",
  name: string,
  signature: string,
): Sql {
  const { named, signed } = MemberSignatureOf(table, kind, name);
  const property = sql`@name = ${lit(SIGNATURE_PROPERTY)}, @value = ${lit(signature)}, ${named}`;
  return sql`IF ${signed} EXEC sys.sp_updateextendedproperty ${property} ELSE EXEC sys.sp_addextendedproperty ${property}`;
}

/** Signs a table that has no signature: the server refuses a second one, whichever session gave the first. */
function SignTable(table: TableName, signature: string): readonly Sql[] {
  const add = sql`EXEC sys.sp_addextendedproperty @name = ${lit(SIGNATURE_PROPERTY)}, @value = ${lit(signature)}, ${OfTable(table)}`;
  return [join([SCHEMA, add], THEN)];
}

function MarkColumn(
  table: TableName,
  { name }: Pick<DeclaredColumn, "name">,
  comment: string,
): readonly Sql[] {
  if (comment !== "") {
    return [join([SCHEMA, Sign(table, "COLUMN", name, comment)], THEN)];
  }
  const { named, signed } = MemberSignatureOf(table, "COLUMN", name);
  const drop = sql`IF ${signed} EXEC sys.sp_dropextendedproperty @name = ${lit(SIGNATURE_PROPERTY)}, ${named}`;
  return [join([SCHEMA, drop], THEN)];
}

function ColumnDefinition(column: ColumnPlan): Sql {
  const name = ident(column.name);
  switch (column.role) {
    case "id":
    case "instance":
      return sql`${name} nvarchar(${int(column.chars)}) ${BINARY} NOT NULL`;
    case "extra":
      return sql`${name} ${PhysicalType(OPAQUE)} NOT NULL DEFAULT N'{}'`;
    case "declared":
      return sql`${name} ${PhysicalType(column.type)} NULL`;
  }
}

/** What a key column holds, which the server computes per row. */
function KeyExpression(key: KeyColumn): Sql {
  const source = JSON_SYNTAX.member(ident(key.source), ...key.path);
  const value = KEY_COLUMNS.held(key.read, source);
  if (!("fit" in key)) {
    return value;
  }
  const width = int(key.fit.width);
  const whole =
    key.fit.kind === "exact"
      ? sql`CASE WHEN DATALENGTH(${value}) > ${int(key.fit.width * KEY_COLUMNS.bytesPerChar)} THEN ${TooWideFor(key.name)} ELSE ${value} END`
      : value;
  return sql`CAST(${whole} AS nvarchar(${width}))`;
}

/** The server indexes a computed column over a `float` only where it is stored. */
function IsStored({ read }: KeyColumn): boolean {
  return read === "double" || read === "ranked-number";
}

function ComputedColumn(name: string, value: Sql, isStored: boolean): Sql {
  const stored = isStored ? sql` PERSISTED` : sql``;
  return sql`${ident(name)} AS (${value})${stored}`;
}

function KeyColumnDefinition(key: KeyColumn): Sql {
  return ComputedColumn(key.name, KeyExpression(key), IsStored(key));
}

function CreateTable(plan: TablePlan, comment: string): readonly Sql[] {
  const definitions = [
    ...plan.columns.map(ColumnDefinition),
    ...plan.keyColumns.map(KeyColumnDefinition),
    sql`PRIMARY KEY CLUSTERED (${ident(INSTANCE_COLUMN)}, ${ident(ID_COLUMN)})`,
  ];
  const create = sql`CREATE TABLE ${TableReference(plan)} (${join(definitions, COMMA)})`;
  const signatures = plan.keyColumns.map((key) =>
    Sign(plan, "COLUMN", key.name, key.definition),
  );
  return [
    create,
    ...SignTable(plan, comment),
    ...(signatures.length === 0 ? [] : [join([SCHEMA, ...signatures], THEN)]),
  ];
}

function AddComputed(
  table: TableName,
  column: Sql,
  name: string,
  signature: string,
): Sql {
  const add = sql`ALTER TABLE ${TableReference(table)} ADD ${column}`;
  return Together([add, SCHEMA, Sign(table, "COLUMN", name, signature)]);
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

/** A value of a column's old type as text, which every type is read back from. */
function AsText(value: Sql, from: SqlType): Sql {
  return IsJsonBacked(from) ? value : SCALAR.cast(value, "text", from.kind);
}

/** A text as a value of a column's new type. The server fails the statement for one that spells none. */
function FromText(text: Sql, to: SqlType): Sql {
  switch (to.kind) {
    case "text":
      return text;
    case "json":
    case "array":
      return sql`CASE WHEN ISJSON(N'[' + ${text} + N']') = 0 THEN CAST(CAST(${lit("a value of the column is no JSON")} AS int) AS nvarchar(1)) ELSE ${text} END`;
    case "timestamp":
      return InUtc(sql`CAST(${text} AS datetimeoffset(3))`);
    default:
      return SCALAR.cast(text, to.kind);
  }
}

/**
 * Gives a column its declared type: a new one takes its values, then its place and its name. The
 * server changes the type of no column an index or a computed column reads, and turns a `float`
 * into a text of six digits. The new column takes the comment too.
 */
function RetypeColumn(
  table: TableName,
  { name, type }: DeclaredColumn,
  comment: string,
  from: RetypedColumn,
): readonly Sql[] {
  const was = StoredType(from.type);
  if (!was) {
    throw new Error(
      `Column '${name}' has the type ${from.type}, which the module gives no column`,
    );
  }
  const target = TableReference(table);
  const retyped = `${RETYPED_PREFIX}${name}`;
  const path = Bind(sql`${target}.${ident(retyped)}`, SPELLING).sql;
  return [
    ...DropColumns(table, from.keyColumns, from.indexes),
    sql`ALTER TABLE ${target} ADD ${ident(retyped)} ${PhysicalType(type)} NULL`,
    ...Unlogged([
      sql`UPDATE ${target} SET ${ident(retyped)} = ${FromText(AsText(ident(name), was), type)}`,
    ]),
    sql`ALTER TABLE ${target} DROP COLUMN ${ident(name)}`,
    sql`EXEC sp_rename ${lit(path)}, ${lit(name)}, N'COLUMN'`,
    ...(comment === "" ? [] : MarkColumn(table, { name }, comment)),
  ];
}

function DropIndex(table: TableName, name: string): Sql {
  return sql`DROP INDEX IF EXISTS ${ident(name)} ON ${TableReference(table)}`;
}

function DropColumns(
  table: TableName,
  columns: readonly string[],
  indexes: readonly string[],
): readonly Sql[] {
  return [
    ...indexes.map((name) => DropIndex(table, name)),
    ...(columns.length === 0
      ? []
      : [
          sql`ALTER TABLE ${TableReference(table)} DROP COLUMN ${join(columns.map(ident), COMMA)}`,
        ]),
  ];
}

/** A column a unique index ends in, beside what it is made from. */
interface ApartColumn {
  readonly name: string;
  readonly signature: string;
  readonly definition: Sql;
}

/** What a part of a unique index holds where a row has no value for it, and whether that reads a stored column. */
function AbsentParts(part: KeyPart): readonly Sql[] {
  switch (part.kind) {
    case "stored":
      return part.column === ID_COLUMN ? [] : [ident(part.column)];
    case "key":
      return [KeyExpression(part.key)];
    case "value":
      return [KeyExpression(part.key.text)];
    default:
      return [];
  }
}

const APART_SIGNATURE = "antelopejs:1:key:apart";

/**
 * The column that keeps rows with no value apart in a unique index, which holds two of SQL Server's
 * NULLs for equal where every other engine does not: a digest of the row's own key where a part of
 * the index is SQL NULL, and SQL NULL elsewhere. None where every part always has a value. It is
 * stored beside a column of a fixed width, which may be a `float`: nothing over one is indexed that
 * is not stored.
 */
function ApartOf(index: IndexPlan): ApartColumn | undefined {
  const parts = index.unique ? index.parts.flatMap(AbsentParts) : [];
  if (parts.length === 0) {
    return undefined;
  }
  const isAbsent = join(
    parts.map((part) => sql`${part} IS NULL`),
    sql` OR `,
  );
  const row = sql`HASHBYTES('SHA2_256', ${ident(INSTANCE_COLUMN)} + ${TEXT_END} + ${ident(ID_COLUMN)})`;
  const signature = `${APART_SIGNATURE}:${index.signature}`;
  const name = KeyColumnName([index.id, "apart"], signature);
  const isStored = index.parts.some(
    (part) =>
      part.kind === "stored" || (part.kind === "key" && IsStored(part.key)),
  );
  return {
    name,
    signature,
    definition: ComputedColumn(
      name,
      sql`CASE WHEN ${isAbsent} THEN CAST(${row} AS binary(32)) END`,
      isStored,
    ),
  };
}

/** How the server at hand builds an index. */
interface Building {
  /** Whether writes go on meanwhile, which the Standard and Express editions do not offer. */
  readonly online: boolean;
}

function BuildIndex(
  { online }: Building,
  table: TableName,
  index: IndexPlan,
  replaces: boolean,
): readonly Sql[] {
  const apart = ApartOf(index);
  const columns = [
    ...index.parts.flatMap(PartColumns),
    ...(apart ? [apart.name] : []),
  ];
  const options = [
    ...(online ? [sql`ONLINE = ON`] : []),
    ...(replaces ? [sql`DROP_EXISTING = ON`] : []),
  ];
  const kind = index.unique ? sql`UNIQUE INDEX` : sql`INDEX`;
  const settings =
    options.length === 0 ? sql`` : sql` WITH (${join(options, COMMA)})`;
  return [
    ...(apart
      ? [
          sql`IF COL_LENGTH(${NameText(table)}, ${lit(apart.name)}) IS NULL BEGIN ${AddComputed(table, apart.definition, apart.name, apart.signature)} END`,
        ]
      : []),
    Together([
      sql`CREATE ${kind} ${ident(index.name)} ON ${TableReference(table)} (${join(columns.map(ident), COMMA)})${settings}`,
      SCHEMA,
      Sign(table, "INDEX", index.name, index.signature),
    ]),
  ];
}

function CreateInstances(registry: InstancesTable): Sql {
  const schema = ident(registry.schema);
  const instance = ident(registry.instance);
  const table = TableReference(registry);
  const columns = [
    sql`${schema} nvarchar(${int(MAX_NAME_CHARS)}) ${BINARY} NOT NULL`,
    sql`${instance} nvarchar(${int(MAX_INSTANCE_ID_CHARS)}) ${BINARY} NOT NULL`,
    sql`${ident(registry.created)} datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()`,
    sql`PRIMARY KEY (${schema}, ${instance})`,
  ];
  return CreateMissing(
    registry,
    sql`CREATE TABLE ${table} (${join(columns, COMMA)})`,
  );
}

function RecordInstance(
  registry: InstancesTable,
  schema: string,
  instance: string,
): Sql {
  const key = sql`${ident(registry.schema)}, ${ident(registry.instance)}`;
  const table = TableReference(registry);
  const recorded = sql`SELECT 1 FROM ${table} WITH (UPDLOCK, HOLDLOCK) WHERE ${ident(registry.schema)} = ${param(schema)} AND ${ident(registry.instance)} = ${param(instance)}`;
  return sql`INSERT INTO ${table} (${key}) SELECT ${param(schema)}, ${param(instance)} WHERE NOT EXISTS (${recorded})`;
}

function FailureOf(error: Error): DdlFailure {
  const number = ServerNumberOf(error);
  if (number !== undefined) {
    return FAILURES.get(number) ?? "refused";
  }
  if (IsStopped(error)) {
    return "interrupted";
  }
  return "code" in error ? "disconnected" : "broken";
}

function TableLock({ table }: TableName): string {
  return LockName(TABLE_LOCK, table);
}

/** DDL that rolls back with its transaction, and index builds that run beside writes where the edition has them. */
export function DdlOf(building: Building): DdlSyntax {
  return {
    transactional: {
      lock: (name) => sql`${WaitForLock(name, "Transaction")}; ${NOTHING}`,
      claim: (tables) =>
        sql`DECLARE @taken int; ${TryLocks(tables.map(TableLock), "Transaction")}`,
      hold: (table) =>
        sql`${WaitForLock(TableLock(table), "Session")}; ${NOTHING}`,
      release: (table) => ReleaseLock(TableLock(table)),
      moveValues: (table, column, moved) =>
        Unlogged([MoveValues(OVERFLOW, table, column, moved)]),
    },
    owns: (comment, observed) =>
      observed.kind === "table" &&
      observed.columns.some((column) => column.name === ID_COLUMN) &&
      ["", comment].includes(observed.comment),
    adopt: SignTable,
    createTable: CreateTable,
    addColumn: (table, column) => [
      sql`ALTER TABLE ${TableReference(table)} ADD ${ColumnDefinition(column)}`,
      ...(column.role === "declared"
        ? Unlogged([MoveValues(OVERFLOW, table, column, "held")])
        : []),
    ],
    modifyColumn: RetypeColumn,
    markColumn: MarkColumn,
    hidesValue: (table, column) => HidesValue(OVERFLOW, table, column),
    addKeyColumn: (table, key) =>
      AddComputed(table, KeyColumnDefinition(key), key.name, key.definition),
    dropColumns: DropColumns,
    addIndex: (table, index) => BuildIndex(building, table, index, false),
    swapIndex: (table, index) => BuildIndex(building, table, index, true),
    dropIndex: DropIndex,
    lockWait: (seconds) =>
      sql`SET LOCK_TIMEOUT ${int(seconds === undefined ? -1 : seconds * MS_PER_SECOND)}`,
    createInstances: CreateInstances,
    recordInstance: RecordInstance,
    failure: FailureOf,
  };
}
