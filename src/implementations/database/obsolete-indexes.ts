import type { Dialect, ObservedTable } from "../../dialect";
import type { TablePlan } from "./plan";

/** What the comment of everything this module makes starts with. */
export const VENDOR = "antelopejs:";

/** A table's plan beside what the catalog holds of it. */
export interface PlanView {
  readonly dialect: Dialect;
  readonly plan: TablePlan;
  readonly observed: ObservedTable;
}

export function IsAdapterSigned(comment: string): boolean {
  return comment.startsWith(VENDOR);
}

/** The indexes the index phase would replace, or drop as signed and undeclared. */
export function ObsoleteIndexes({
  dialect,
  plan,
  observed,
}: PlanView): string[] {
  const { fold } = dialect.names;
  const signatures = new Map(
    plan.indexes.map((index) => [fold(index.name), index.signature]),
  );
  return observed.indexes.flatMap(({ name, comment }) => {
    const signature = signatures.get(fold(name));
    const isObsolete =
      signature === undefined
        ? IsAdapterSigned(comment)
        : signature !== comment;
    return isObsolete ? [name] : [];
  });
}

/**
 * The indexes any of whose parts is one of `columns`. The catalog names no column of a part that is
 * an expression, which only an obsolete index can key on a column that goes.
 */
export function IndexesOver(
  view: PlanView,
  columns: readonly string[],
): string[] {
  const { fold } = view.dialect.names;
  const dropped = new Set(columns.map(fold));
  const obsolete = new Set(ObsoleteIndexes(view));
  return view.observed.indexes
    .filter(({ name, columns: parts }) =>
      parts.some((part) =>
        part === undefined ? obsolete.has(name) : dropped.has(fold(part)),
      ),
    )
    .map((index) => index.name);
}
