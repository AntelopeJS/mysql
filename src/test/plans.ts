import { type Sql, sql } from "../statement";
import { AcquireConnection, type HeldConnection, Read } from "../connection";
import { IsDocument, IsString } from "../implementations/database/guards";
import { NativeSql, OnPostgres } from "./native-sql";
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
  readonly "Index Name"?: string;
  readonly "Index Cond"?: string;
  readonly "Total Cost": number;
  /** How often the node ran, in a plan that did. */
  readonly "Actual Loops"?: number;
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
    IsCount(value["Rows Removed by Filter"]) &&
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

/** How PostgreSQL's own plan joins: its outermost join, then the indexes under it. */
export async function JoinRead(statement: Sql): Promise<string> {
  const nodes = await PlanNodes(statement);
  const join = nodes.find((node) => JOINS.has(node["Node Type"]));
  const indexes = join
    ? [...NodesOf(join)].flatMap((node) => node["Index Name"] ?? [])
    : [];
  return [join?.["Node Type"], ...indexes].join(" ");
}

/** What MySQL and MariaDB note beside a table function, which no index could serve. */
const TABLE_FUNCTION = /^Table function/;

/** The index each stored table the live server reads is read through, `null` where it is none. */
export async function IndexesRead(statement: Sql): Promise<string[]> {
  if (OnPostgres()) {
    const scans = await PostgresIndexes(statement);
    return scans.map((scan) => scan["Index Name"]);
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
  const plan = await Read(sql`EXPLAIN FORMAT=TRADITIONAL ${statement}`);
  return plan
    .filter((row) => String(row.get("ref")).startsWith("const,"))
    .map((row) => String(row.get("key")));
}

/** The name the live server gives a declared index, or the primary key where the table's `_id` is named. */
export function IndexName(tableId: string, index: string): string {
  if (index === "_id") {
    return NativeSql().primaryKey(tableId);
  }
  return OnPostgres() ? `${tableId}_${index}` : index;
}
