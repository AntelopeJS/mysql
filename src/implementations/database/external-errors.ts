import type { Dialect } from "../../dialect";
import type {
  ExternalFailure,
  ExternalFailureKind,
} from "../../dialect/external";
import type { ExternalRelation } from "./fields";

/** What went wrong with a write, in terms a caller can act on without reading the engine's errnos. */
export type ExternalWriteErrorKind = ExternalFailureKind;

/** What an {@link ExternalWriteError} says beside its message. */
interface ExternalWriteFacts {
  kind: ExternalWriteErrorKind;
  fields?: string[];
  constraint?: string;
  code?: string;
  detail?: string;
}

/**
 * A write to an external relation the database, or the adapter on its behalf, refused.
 *
 * It carries what a later mapping to an HTTP status needs (the kind, the field or the constraint,
 * the server's errno and message) without importing anything an interface package defines.
 */
export class ExternalWriteError extends Error {
  public readonly kind: ExternalWriteErrorKind;
  public readonly fields: string[];
  public readonly constraint?: string;
  public readonly code?: string;
  public readonly detail?: string;

  public constructor(message: string, facts: ExternalWriteFacts) {
    super(message);
    this.name = "ExternalWriteError";
    this.kind = facts.kind;
    this.fields = facts.fields ?? [];
    this.constraint = facts.constraint;
    this.code = facts.code;
    this.detail = facts.detail;
  }
}

const COLUMN_SEPARATOR = ", ";

/** The index a duplicate names, or each column SQLite lists for it, without the `table.` before it. */
function IndexOf(
  key: string | undefined,
  external: ExternalRelation,
): string | undefined {
  const prefix = `${external.table}.`;
  return key
    ?.split(COLUMN_SEPARATOR)
    .map((part) => (part.startsWith(prefix) ? part.slice(prefix.length) : part))
    .join(COLUMN_SEPARATOR);
}

/** A refused write as its message needs it: the constraint it broke is named as the engine quotes one. */
type Message = (
  failure: ExternalFailure,
  external: ExternalRelation,
  constraint: string,
) => string;

/** A constraint the server did not name. */
const UNNAMED = "?";

const MESSAGES: Record<ExternalWriteErrorKind, Message> = {
  invalid: (failure, external) =>
    `Field '${external.schema}.${external.table}.${failure.column ?? "?"}' cannot hold the value written: ${failure.detail}`,
  missing: (failure, external) =>
    `Field '${external.schema}.${external.table}.${failure.column ?? "?"}' of ${external.label} is required`,
  duplicate: (failure, external, constraint) =>
    `A row of ${external.label} already has this value of unique ${constraint}: ${failure.detail}`,
  reference: (failure, external, constraint) =>
    `A referenced row does not exist for ${constraint} of ${external.label}: ${failure.detail}`,
  referenced: (failure, external, constraint) =>
    `The row of ${external.label} is still referenced through ${constraint}: ${failure.detail}`,
  check: (_failure, external, constraint) =>
    `The row breaks check ${constraint} of ${external.label}`,
  forbidden: (failure, external) =>
    `The connected account may not write to ${external.label}: ${failure.detail}`,
};

/** A server error from writing an external relation, as a readable {@link ExternalWriteError}. */
export function ExternalWriteFailure(
  dialect: Dialect,
  error: Error,
  external: ExternalRelation,
  isDelete: boolean,
): Error {
  const failure = dialect.external.failure(error, isDelete);
  if (!failure) {
    return error;
  }
  const constraint =
    failure.kind === "duplicate"
      ? IndexOf(failure.constraint, external)
      : failure.constraint;
  return new ExternalWriteError(
    MESSAGES[failure.kind](
      failure,
      external,
      constraint === undefined
        ? UNNAMED
        : dialect.spelling.identifier(constraint),
    ),
    {
      kind: failure.kind,
      fields: failure.column === undefined ? [] : [failure.column],
      constraint,
      code: failure.code,
      detail: failure.detail,
    },
  );
}

/** A value a check refused before the write ran, with the field it was given for. */
export interface RefusedValue {
  readonly field: string;
  readonly message: string;
}

/** The write a validation refused before it ran, naming every field that failed. */
export function InvalidValues(refused: readonly RefusedValue[]): Error {
  return new ExternalWriteError(
    refused.map((value) => value.message).join("; "),
    { kind: "invalid", fields: refused.map((value) => value.field) },
  );
}
