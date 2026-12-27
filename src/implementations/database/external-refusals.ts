import type { ExternalRelation } from "./fields";

/**
 * Refuses `atomicMutation`, whose contract needs a missing field told apart from a NULL one, which a
 * declared SQL column cannot do.
 */
export function ExternalWriteRefusal(
  external: ExternalRelation,
  stage: string,
): Error {
  return new Error(
    `The '${stage}' stage is not supported on ${external.label}, an external relation: its contract tells a missing field from a NULL one, which a column cannot`,
  );
}

/** Refuses a feed, which needs the change log and triggers an owned table has and this one does not. */
export function ExternalFeedRefusal(external: ExternalRelation): Error {
  return new Error(
    `changes() needs the adapter's change log, which ${external.label} does not have: it is an external relation, and the adapter installs nothing on it`,
  );
}

/** Refuses a batch, since each write to an external relation runs in a transaction of its own. */
export function ExternalBatchRefusal(external: ExternalRelation): Error {
  return new Error(
    `A batch is not supported on ${external.label}, an external relation: run its queries one by one`,
  );
}

/** Refuses an instance lifecycle stage, since an external relation has no instances to manage. */
export function ExternalInstanceRefusal(stage: string): Error {
  return new Error(
    `The '${stage}' stage manages instances, and an external instance's relations have none: read them through the default instance`,
  );
}

/** Refuses reading by key a relation that has none, naming the field reads that still work. */
export function KeylessRefusal(external: ExternalRelation): Error {
  return new Error(
    `${external.label} has no primary key and no unique index over NOT NULL columns, so its rows have no _id and cannot be read by key: filter on a field, or getAll by a field name`,
  );
}
