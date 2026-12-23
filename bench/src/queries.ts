import { NestedSpecs } from "./nested-queries";
import { OPERATIONS } from "./operation-queries";
import type { QueryCase, QueryKind } from "./query";

/** The kinds of query, in the order the report lists them. */
export const KINDS: readonly QueryKind[] = [
  "filter",
  "orderBy",
  "lookup",
  "get",
  "group",
  "instance",
  "write",
  "feed",
];

/** Every query, on each of the tables it is asked of. */
export function QueryCases(): QueryCase[] {
  const specs = [
    ...NestedSpecs("title"),
    ...NestedSpecs("heading"),
    ...OPERATIONS,
  ].sort((left, right) => KINDS.indexOf(left.kind) - KINDS.indexOf(right.kind));
  return specs.flatMap((spec) =>
    spec.tables.map((indexed) => ({
      ...spec,
      indexed,
      id: [
        spec.kind,
        spec.question,
        spec.form,
        indexed ? "indexed" : "bare",
      ].join(":"),
    })),
  );
}
