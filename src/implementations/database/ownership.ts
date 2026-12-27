import { TableLabel } from "../../dialect/names";
import { type PlanView, VENDOR } from "./obsolete-indexes";
import type { TablePlan } from "./plan";

const OWNERSHIP = `${VENDOR}1:table:`;

/** The comment that marks a table as this module's, naming the schema and table it stores. */
export function OwnershipComment(plan: TablePlan): string {
  return `${OWNERSHIP}${JSON.stringify([plan.schemaId, plan.tableId])}`;
}

/** The schema and table an ownership comment names, or nothing for any other comment. */
function OwnerIn(comment: string): string | undefined {
  if (!comment.startsWith(OWNERSHIP)) {
    return undefined;
  }
  const owner: unknown = JSON.parse(comment.slice(OWNERSHIP.length));
  return Array.isArray(owner) ? owner.join(".") : undefined;
}

/**
 * Refuses a table that is not the plan's: another schema's, whose ids give a table of the same name,
 * or one the module did not create.
 */
export function AssertOwned({ dialect, plan, observed }: PlanView): void {
  if (dialect.ddl.owns(OwnershipComment(plan), observed)) {
    return;
  }
  const table = TableLabel(plan);
  const wanted = `${plan.schemaId}.${plan.tableId}`;
  const owner =
    observed.kind === "table" ? OwnerIn(observed.comment) : undefined;
  throw new Error(
    owner === undefined
      ? `Table '${table}' already exists and was not created by @antelopejs/sql for '${wanted}'; rename or drop it, or set another schemaPrefix`
      : `Table '${table}' holds the rows of '${owner}', so '${wanted}' cannot use it; rename one, or set another schemaPrefix`,
  );
}
