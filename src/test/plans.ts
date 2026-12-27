import { type Sql, lit, sql } from "../statement";
import { AcquireConnection, type HeldConnection, Read } from "../connection";
import { IsDocument, IsString } from "../implementations/database/guards";
import { OpenElsewhere } from "./elsewhere";
import { NativeSql, OnPostgres, OnSqlite, OnSqlServer } from "./native-sql";
import { ReadOn } from "./tables";

/**
 * PostgreSQL's plan with sequential scans priced out, so the answer says whether an index can serve
 * the statement rather than whether the statistics of the day prefer it.
 */
async function PostgresIndexes(statement: Sql): Promise<IndexScan[]> {
  const held = await AcquireConnection();
  try {
    await held.apply(sql`SET enable_seqscan = off`);
    const nodes = await PlanNodes(statement, held);
    return nodes.filter(IsIndexScan);
  } finally {
    await held.apply(sql`RESET enable_seqscan`);
    held.release();
  }
}

/** A node of a JSON plan of PostgreSQL. */
export interface PlanNode {
  readonly "Node Type": string;
  readonly "Relation Name"?: string;
  readonly "Index Name"?: string;
  readonly "Index Cond"?: string;
  readonly "Total Cost": number;
  /** How often the node ran, in a plan that did. */
  readonly "Actual Loops"?: number;
  /** The rows each run handed on, in a plan that ran. */
  readonly "Actual Rows"?: number;
  /** The rows each run read and then dropped, in a plan that ran. */
  readonly "Rows Removed by Filter"?: number;
  readonly Plans?: readonly PlanNode[];
}

/** A node that reads an index. */
interface IndexScan extends PlanNode {
  readonly "Index Name": string;
}

function IsIndexScan(node: PlanNode): node is IndexScan {
  return node["Index Name"] !== undefined;
}

function IsCount(value: unknown): value is number | undefined {
  return value === undefined || typeof value === "number";
}

function IsNode(value: unknown): value is PlanNode {
  return (
    IsDocument(value) &&
    IsString(value["Node Type"]) &&
    typeof value["Total Cost"] === "number" &&
    IsCount(value["Actual Loops"]) &&
    IsCount(value["Actual Rows"]) &&
    IsCount(value["Rows Removed by Filter"]) &&
    (value["Relation Name"] === undefined ||
      IsString(value["Relation Name"])) &&
    (value["Index Name"] === undefined || IsString(value["Index Name"])) &&
    (value["Index Cond"] === undefined || IsString(value["Index Cond"])) &&
    (value.Plans === undefined ||
      (Array.isArray(value.Plans) && value.Plans.every(IsNode)))
  );
}

function PlanOf(entry: unknown): PlanNode | undefined {
  const plan: unknown = IsDocument(entry) ? entry.Plan : undefined;
  return IsNode(plan) ? plan : undefined;
}

const JOINS = new Set(["Hash Join", "Merge Join", "Nested Loop"]);

function* NodesOf(node: PlanNode): Generator<PlanNode> {
  yield node;
  for (const child of node.Plans ?? []) {
    yield* NodesOf(child);
  }
}

async function Explained(
  explain: Sql,
  statement: Sql,
  held?: HeldConnection,
): Promise<PlanNode[]> {
  const [row] = await ReadOn(sql`${explain} ${statement}`, held);
  const plans: unknown = JSON.parse(String(row.get("QUERY PLAN")));
  const root = Array.isArray(plans) ? PlanOf(plans[0]) : undefined;
  if (!root) {
    throw new Error("PostgreSQL answered no JSON plan");
  }
  return [...NodesOf(root)];
}

/** Every node of the plan PostgreSQL picks, the root first. */
export function PlanNodes(
  statement: Sql,
  held?: HeldConnection,
): Promise<PlanNode[]> {
  return Explained(sql`EXPLAIN (FORMAT JSON)`, statement, held);
}

/** The rows PostgreSQL reads and then drops as it runs the statement, over its whole plan. */
export async function RowsDropped(
  statement: Sql,
  held: HeldConnection,
): Promise<number> {
  const nodes = await Explained(
    sql`EXPLAIN (ANALYZE, FORMAT JSON)`,
    statement,
    held,
  );
  return nodes.reduce(
    (sum, node) =>
      sum + (node["Rows Removed by Filter"] ?? 0) * (node["Actual Loops"] ?? 0),
    0,
  );
}

/** The index SQLite builds for one statement, over rows it would else read again for each outer one. */
const BUILT_INDEX = "automatic index";

/**
 * The steps of the plan SQLite picks. It explains a statement from the schema the connection last
 * read, and only a statement that runs notices an index another connection built since.
 */
async function SqliteSteps(statement: Sql): Promise<string[]> {
  await Read(sql`SELECT COUNT(*) FROM sqlite_schema`);
  const steps = await Read(sql`EXPLAIN QUERY PLAN ${statement}`);
  return steps.map((row) => String(row.get("detail")));
}

/** The terms of a read that takes every row of an instance, as the one of a join's outer rows does. */
const ONE_INSTANCE = "_instance=?";

/** How SQLite's plan looks the inner rows of a join up: through an index it builds, or the stored ones. */
async function SqliteJoin(statement: Sql): Promise<string> {
  const steps = await SqliteSteps(statement);
  if (steps.some((detail) => / USING AUTOMATIC /.test(detail))) {
    return BUILT_INDEX;
  }
  const reads = await SqliteReads(statement);
  return reads
    .flatMap(({ index, terms }) =>
      index && !["", ONE_INSTANCE].includes(terms) ? [index] : [],
    )
    .join(" ");
}

/** A read of an index in SQL Server's plan: its attributes, and what stands inside it. */
const INDEX_SCAN = /<IndexScan\b([^>]*)>(.*?)<\/IndexScan>/gs;
const SCANNED =
  /<Object\b[^>]*\bSchema="\[(\w+)\]"[^>]*\bIndex="\[([^"]*)\]"([^>]*)/;
const SEEK = /<SeekPredicates>.*?<SeekKeys>(.*?)<\/SeekKeys>/s;
const SOUGHT = /<RangeColumns>(.*?)<\/RangeColumns>/gs;
const COLUMN = /<ColumnReference\b[^>]*\bColumn="([^"]*)"/g;
/** The name the server makes up for a primary key that has none. */
const KEY_NAME = /^PK__/;

/** An index SQL Server reads a stored table through, and the columns of its key it finds the rows by. */
interface SqlServerRead {
  readonly index: string | null;
  readonly sought: readonly string[];
}

/** The indexes a plan reads, those it only takes the rest of a row from left out. */
function ReadsOf(plan: string): SqlServerRead[] {
  return [...plan.matchAll(INDEX_SCAN)].flatMap(([, attributes, scan]) => {
    const [, schema, name, kind] = SCANNED.exec(scan) ?? [];
    if (/\bLookup="(?:1|true)"/.test(attributes) || !name || schema === "sys") {
      return [];
    }
    const [, keys = ""] = SEEK.exec(scan) ?? [];
    const sought = [...keys.matchAll(SOUGHT)].flatMap(([, columns]) =>
      [...columns.matchAll(COLUMN)].map(([, column]) => column),
    );
    const isWhole = sought.length === 0 && kind.includes('"Clustered"');
    const index = KEY_NAME.test(name) ? NativeSql().primaryKey("") : name;
    return [{ index: isWhole ? null : index, sought }];
  });
}

/** What SQL Server calls the column of a plan it answers beside a statement's rows. */
const PLAN_COLUMN = /XML Showplan$/;

/** The plan SQL Server runs a statement by, with its arguments, as the plan depends on them. */
async function SqlServerPlan(statement: Sql): Promise<string> {
  const held = await AcquireConnection();
  try {
    await held.apply(sql`SET STATISTICS XML ON`);
    const rows = await held.read(statement);
    return rows
      .flatMap((row) =>
        [...row.entries()].flatMap(([name, plan]) =>
          PLAN_COLUMN.test(name) ? [String(plan)] : [],
        ),
      )
      .join("\n");
  } finally {
    await held.apply(sql`SET STATISTICS XML OFF`);
    held.release();
  }
}

/** The indexes whose rows a plan of SQL Server finds by the instance and one value more. */
function LookupsOf(plan: string): string[] {
  return ReadsOf(plan)
    .filter(({ sought }) => new Set(sought).size > 1)
    .map(({ index }) => String(index));
}

/** The indexes SQL Server finds a statement's rows in by their key, one it reads whole left out. */
export async function IndexesSought(statement: Sql): Promise<string[]> {
  return ReadsOf(await SqlServerPlan(statement)).flatMap(({ index, sought }) =>
    index !== null && sought.length > 0 ? [index] : [],
  );
}

/** A step of SQL Server's plan that holds the inner rows of a join, so that it reads them once for every outer row. */
const HELD_ROWS =
  /<RelOp\b[^>]*\bPhysicalOp="(?:(?:Hash Match|Merge Join)" LogicalOp="Inner Join"|(?:Table|Index) Spool")/;

/** What {@link JoinRead} answers for a join of SQL Server that holds its inner rows. */
const READ_ONCE = "read once";

/**
 * How the plan PostgreSQL or SQLite picks joins: PostgreSQL's outermost join and then the indexes
 * under it, and the index SQLite, which joins by nested loops alone, or SQL Server looks each row up
 * through. SQL Server's says so where it holds the inner rows instead.
 */
export async function JoinRead(statement: Sql): Promise<string> {
  if (OnSqlite()) {
    return SqliteJoin(statement);
  }
  if (OnSqlServer()) {
    const plan = await SqlServerPlan(statement);
    return HELD_ROWS.test(plan) ? READ_ONCE : LookupsOf(plan).join(" ");
  }
  const nodes = await PlanNodes(statement);
  const join = nodes.find((node) => JOINS.has(node["Node Type"]));
  const indexes = join
    ? [...NodesOf(join)].flatMap((node) => node["Index Name"] ?? [])
    : [];
  return [join?.["Node Type"], ...indexes].join(" ");
}

/** A step of SQLite's plan that reads a stored table: how, through which index, and by which terms of its key. */
const TABLE_STEP =
  /^(?:SCAN|SEARCH) (?!CONSTANT)(\S+)(?: USING (?:COVERING )?(?:INDEX (\S+)|INTEGER (PRIMARY KEY))(?: \((.*)\))?)?/;
/** What SQLite calls the rows of a list or of an object, which no index could serve. */
const EACH_ROW = /VIRTUAL TABLE INDEX/;

/** An index SQLite reads a stored table through, by its table's id and its own, and the terms it looks rows up by. */
interface SqliteRead {
  readonly index: string | null;
  readonly terms: string;
}

/** What SQLite calls the index of a key a table declares. */
const KEY_INDEX = /^sqlite_autoindex_/;

/** An index's name without its schema's, which the module puts before the table's. */
function WithoutSchema(name: string): string {
  const [, own = name] = /^.*?__(.*)$/s.exec(name) ?? [];
  return own.replace(KEY_INDEX, "");
}

/** How SQLite reads each stored table of a statement, in the order it reaches them. */
async function SqliteReads(statement: Sql): Promise<SqliteRead[]> {
  const steps = await SqliteSteps(statement);
  return steps.flatMap((detail) => {
    const step = EACH_ROW.test(detail) ? null : TABLE_STEP.exec(detail);
    if (!step) {
      return [];
    }
    const [, , index, rowNumber = null, terms = ""] = step;
    return [{ index: index ? WithoutSchema(index) : rowNumber, terms }];
  });
}

/** What MySQL and MariaDB note beside a table function, which no index could serve. */
const TABLE_FUNCTION = /^Table function/;

/** The index each stored table the live server reads is read through, `null` where it is none. */
export async function IndexesRead(statement: Sql): Promise<string[]> {
  if (OnPostgres()) {
    const scans = await PostgresIndexes(statement);
    return scans.map((scan) => scan["Index Name"]);
  }
  if (OnSqlite()) {
    return (await SqliteReads(statement)).map(({ index }) => String(index));
  }
  if (OnSqlServer()) {
    const plan = await SqlServerPlan(statement);
    return ReadsOf(plan).map(({ index }) => String(index));
  }
  const plan = await Read(sql`EXPLAIN FORMAT=TRADITIONAL ${statement}`);
  return plan
    .filter((row) => !TABLE_FUNCTION.test(String(row.get("Extra"))))
    .map((row) => String(row.get("key")));
}

/** A condition on the instance and on what an index keys on after it. */
const PAST_INSTANCE = /_instance = .+ AND /;

/** The indexes whose rows the live server finds by the instance and one value more. */
export async function LookedUpThrough(statement: Sql): Promise<string[]> {
  if (OnPostgres()) {
    const scans = await PostgresIndexes(statement);
    return scans
      .filter((scan) => PAST_INSTANCE.test(scan["Index Cond"] ?? ""))
      .map((scan) => scan["Index Name"]);
  }
  if (OnSqlite()) {
    return (await SqliteReads(statement))
      .filter(({ terms }) => terms.startsWith(`${ONE_INSTANCE} AND `))
      .map(({ index }) => String(index));
  }
  if (OnSqlServer()) {
    return LookupsOf(await SqlServerPlan(statement));
  }
  const plan = await Read(sql`EXPLAIN FORMAT=TRADITIONAL ${statement}`);
  return plan
    .filter((row) => String(row.get("ref")).startsWith("const,"))
    .map((row) => String(row.get("key")));
}

async function RowsReadSoFar(held: HeldConnection): Promise<number> {
  const counters = await ReadOn(
    sql`SHOW SESSION STATUS LIKE 'Handler_read%'`,
    held,
  );
  return counters.reduce((sum, row) => sum + Number(row.get("Value")), 0);
}

/** The rows MySQL or MariaDB reads as it runs the statement, from its tables and the ones it builds. */
export async function RowsRead(statement: Sql): Promise<number> {
  const held = await AcquireConnection();
  try {
    const before = await RowsReadSoFar(held);
    await ReadOn(statement, held);
    return (await RowsReadSoFar(held)) - before;
  } finally {
    held.release();
  }
}

/** The most rows one step of PostgreSQL's plan reads from a table, as it runs the statement. */
async function PostgresRowsOfOneStep(statement: Sql): Promise<number> {
  const held = await AcquireConnection();
  try {
    const nodes = await Explained(
      sql`EXPLAIN (ANALYZE, FORMAT JSON)`,
      statement,
      held,
    );
    return Math.max(
      ...nodes
        .filter((node) => node["Relation Name"] !== undefined)
        .map(
          (node) =>
            ((node["Actual Rows"] ?? 0) +
              (node["Rows Removed by Filter"] ?? 0)) *
            (node["Actual Loops"] ?? 0),
        ),
    );
  } finally {
    held.release();
  }
}

/** A step that sorts the rows a write selects, or locks them. */
const SELECTS_KEYS = /Sort$|^LockRows$/;

/** The most times one step that selects the keys of a write ran, as PostgreSQL runs the statement. */
export async function RunsOfKeySelection(statement: Sql): Promise<number> {
  const nodes = await Explained(sql`EXPLAIN (ANALYZE, FORMAT JSON)`, statement);
  return Math.max(
    ...nodes
      .filter((node) => SELECTS_KEYS.test(node["Node Type"]))
      .map((node) => node["Actual Loops"] ?? 0),
  );
}

const ROWS_READ = /\bActualRowsRead="(\d+)"/g;

/**
 * Runs a write and answers how many rows it read: the most one step of its plan read on
 * PostgreSQL and SQL Server, and all it read on MySQL and MariaDB. SQLite counts none, so it
 * answers none where every step finds its rows through an index, and runs nothing.
 */
export async function RowsReadByWrite(statement: Sql): Promise<number> {
  if (OnPostgres()) {
    return PostgresRowsOfOneStep(statement);
  }
  if (OnSqlite()) {
    const reads = await SqliteReads(statement);
    return reads.every(({ index }) => index !== null) ? 0 : Infinity;
  }
  if (OnSqlServer()) {
    const plan = await SqlServerPlan(statement);
    return Math.max(
      ...[...plan.matchAll(ROWS_READ)].map(([, rows]) => Number(rows)),
    );
  }
  const held = await AcquireConnection();
  try {
    const before = await RowsReadSoFar(held);
    await held.write(statement);
    return (await RowsReadSoFar(held)) - before;
  } finally {
    held.release();
  }
}

/** One of MariaDB's counters of a session that holds nothing another test left, once it runs a statement. */
export async function Counted(
  counter: "Handler_tmp_write" | "Handler_read_key" | "Max_memory_used",
  statement: Sql,
): Promise<number> {
  const elsewhere = await OpenElsewhere();
  const held = await elsewhere.acquire();
  try {
    await held.apply(sql`FLUSH STATUS`);
    await held.read(statement);
    const [row] = await held.read(
      sql`SHOW SESSION STATUS LIKE ${lit(counter)}`,
    );
    return Number(row.get("Value"));
  } finally {
    held.release();
    await elsewhere.end();
  }
}

/** The name the live server gives a declared index, or the primary key where the table's `_id` is named. */
export function IndexName(tableId: string, index: string): string {
  if (index === "_id") {
    return NativeSql().primaryKey(tableId);
  }
  return NativeSql().index(tableId, index);
}
