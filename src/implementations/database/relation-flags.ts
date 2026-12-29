import type { Relation } from "./relation";

export type RelationFlag =
  | "projection"
  | "limit"
  | "offset"
  | "distinct"
  | "ordered"
  | "aggregated";

/**
 * The flags that block absorbing a predicate into `WHERE`, which is the relation's own clause order.
 * A `WHERE` runs before the clauses that choose rows and cannot mention an aggregate, and a pending
 * projection blocks it as it blocks every stage that resolves a field.
 */
export const WHERE_BLOCKERS: readonly RelationFlag[] = [
  "projection",
  "limit",
  "offset",
  "distinct",
  "aggregated",
];

type RelationPredicate = (relation: Relation) => boolean;

const FLAG_PREDICATES: Record<RelationFlag, RelationPredicate> = {
  projection: (relation) => relation.projection !== undefined,
  limit: (relation) => relation.limit !== undefined,
  offset: (relation) => relation.offset !== undefined,
  distinct: (relation) => relation.distinct,
  ordered: (relation) => relation.orderBy.length > 0,
  aggregated: (relation) => relation.aggregated,
};

const UNMERGED: readonly RelationFlag[] = [
  "limit",
  "offset",
  "distinct",
  "aggregated",
];

/** Whether the engine reads the relation apart, rather than merging it into the statement around it. */
export function IsUnmerged(relation: Relation): boolean {
  return relation.overUnmerged === true || IsApart(relation);
}

/** Whether the engine computes the relation's own select before the statement around it reads its rows. */
export function IsApart(relation: Relation): boolean {
  return relation.fenced === true || HasFlag(relation, UNMERGED);
}

/** Whether any of the flags is set on the relation. */
export function HasFlag(
  relation: Relation,
  flags: readonly RelationFlag[],
): boolean {
  return flags.some((flag) => FLAG_PREDICATES[flag](relation));
}
