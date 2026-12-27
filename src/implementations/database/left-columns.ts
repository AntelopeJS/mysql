import { Bind, type Sql, sql } from "../../statement";
import type { Dialect, ObservedColumn } from "../../dialect";
import type { MovedValues } from "../../dialect/overflow-moves";
import { type PlanView, VENDOR } from "./obsolete-indexes";
import type { DeclaredColumn } from "./plan";
import { BOOL, FLOAT, OPAQUE, type SqlType, TEXT, TIMESTAMP } from "./types";

/**
 * The comment of a column whose field may sit in `_extra` on some rows, where it is newer than what
 * the column holds: one just added, or one whose field was left undeclared.
 */
export const PENDING = `${VENDOR}1:pending`;

/**
 * {@link PENDING} for a column that had, when its field was left undeclared, rows with an older
 * value in `_extra` that the column cannot hold, such as a null. No such value tells which is newer.
 */
export const PENDING_HELD = `${PENDING}:held`;

/** The answer for a column whose field is not known, so none of its older values is lost. */
const HIDES = sql`SELECT 1 AS hidden`;

const MOVED: ReadonlyMap<string, MovedValues> = new Map([
  [PENDING, "all"],
  [PENDING_HELD, "held"],
]);

/** Which values of `_extra` a column's comment says are still to move into it, if any. */
export function PendingValues(
  column: ObservedColumn | undefined,
): MovedValues | undefined {
  return column && MOVED.get(column.comment);
}

/**
 * Marks a column whose field is no longer declared, before any write of this definition puts the
 * field in `_extra`. `marks` holds the statements of each mark, and `hidesValue` answers which.
 */
export interface LeaveStep {
  readonly kind: "leaveColumn";
  readonly target: string;
  readonly hidesValue: Sql;
  readonly marks: Record<MovedValues, readonly Sql[]>;
}

/** The type of a column as the engine's catalog spells it. */
export function CatalogType({ sql, spelling }: Dialect, type: SqlType): string {
  return Bind(sql.physical(type), spelling).sql.toLowerCase();
}

/** An undeclared column as the declaration it had made it, or nothing for one the module did not make so. */
function Undeclared(
  dialect: Dialect,
  { name, type, generated, constrained }: ObservedColumn,
): DeclaredColumn | undefined {
  const declared = [TEXT, FLOAT, BOOL, TIMESTAMP, OPAQUE].find(
    (one) => CatalogType(dialect, one) === type,
  );
  return declared && !generated && !constrained
    ? { role: "declared", name, field: name, type: declared }
    : undefined;
}

/** Takes a cut name past the engine's limit, which it may miss by three bytes to end between characters. */
const PADDING = "____";

/** Whether a column's name may be the cut one of a longer field, which nothing in the catalog spells. */
function MayBeCut({ names }: Dialect, column: string): boolean {
  const longer = `${column}${PADDING}`;
  return names.fit(longer) !== longer;
}

/** The step that marks the first of `undeclared` with no comment yet. */
export function LeaveStepOf(
  { dialect, plan }: PlanView,
  undeclared: readonly ObservedColumn[],
): LeaveStep | undefined {
  const [column] = undeclared.flatMap((found) =>
    found.comment === "" ? (Undeclared(dialect, found) ?? []) : [],
  );
  if (!column) {
    return undefined;
  }
  const { ddl } = dialect;
  return {
    kind: "leaveColumn",
    target: column.name,
    hidesValue: MayBeCut(dialect, column.name)
      ? HIDES
      : ddl.hidesValue(plan, column),
    marks: {
      all: ddl.markColumn(plan, column, PENDING),
      held: ddl.markColumn(plan, column, PENDING_HELD),
    },
  };
}
