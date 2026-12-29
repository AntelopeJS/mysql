import type {
  ExternalFailure,
  ExternalFailureKind,
  ExternalMeasureSyntax,
  ExternalSyntax,
} from "../external";
import { int, param, sql } from "../../statement";
import { LOCK_NOT_AVAILABLE, QUERY_CANCELED, UNIQUE_VIOLATION } from "./errors";
import { EXTERNAL_CATALOG } from "./external-catalog";
import { AsType, EXTERNAL_TYPES } from "./external-types";
import { NullOverUnread } from "./null-over-unread";
import { type ServerError, ServerErrorOf } from "./server-error";

const LOCK_TIMEOUT_MS = 1000;
const SAMPLE_SEED = 42;

const FOREIGN_KEY_VIOLATION = "23503";
/** What PostgreSQL 18 answers where the key says `RESTRICT`, and an older one as any other violation. */
const RESTRICT_VIOLATION = "23001";

const FAILURES: ReadonlyMap<string, ExternalFailureKind> = new Map([
  ["23502", "missing"],
  [UNIQUE_VIOLATION, "duplicate"],
  [RESTRICT_VIOLATION, "referenced"],
  [FOREIGN_KEY_VIOLATION, "reference"],
  ["23514", "check"],
  ["42501", "forbidden"],
]);

/** The marks the server's translations quote a name with, one before it and one after. */
const QUOTE_MARKS = /["«»„“”]/g;
/** The marks around the two names a violation always gives: the table that holds the key, and the key. */
const MARKS_OF_TABLE_AND_KEY = 4;

const TIMEOUTS: readonly string[] = [QUERY_CANCELED, LOCK_NOT_AVAILABLE];

/**
 * Whether a foreign key violation is of a row that others still reference. The server gives both
 * sides one code and the same fields, in a message of its own language. Only this side's message
 * quotes a third name, the referenced table's.
 */
function IsStillReferenced(
  message: string,
  { state, table = "", constraint = "" }: ServerError,
): boolean {
  const others = message.replaceAll(constraint, "").replaceAll(table, "");
  const marks = others.match(QUOTE_MARKS) ?? [];
  return (
    state === FOREIGN_KEY_VIOLATION && marks.length > MARKS_OF_TABLE_AND_KEY
  );
}

function Failure(error: Error): ExternalFailure | undefined {
  const server = ServerErrorOf(error);
  const lost = server && NullOverUnread(error);
  if (lost) {
    return {
      kind: "invalid",
      code: server.state,
      column: lost.column,
      detail: `a null over ${lost.held}, which a read cannot answer as a date`,
    };
  }
  const kind = server && FAILURES.get(server.state);
  if (!server || !kind) {
    return undefined;
  }
  return {
    kind: IsStillReferenced(error.message, server) ? "referenced" : kind,
    code: server.state,
    column: server.column,
    constraint: server.constraint,
    detail: server.detail ?? error.message,
  };
}

const MEASURES: ExternalMeasureSyntax = {
  open: (timeoutMs) => [
    sql`BEGIN READ ONLY`,
    sql`SET LOCAL statement_timeout = ${int(timeoutMs)}`,
    sql`SET LOCAL lock_timeout = ${int(LOCK_TIMEOUT_MS)}`,
  ],
  close: sql`ROLLBACK`,
  restores: true,
  savepoint: {
    open: sql`SAVEPOINT measure`,
    release: sql`RELEASE SAVEPOINT measure`,
    rollback: sql`ROLLBACK TO SAVEPOINT measure`,
  },
  failure: (error) => {
    const state = ServerErrorOf(error)?.state;
    return {
      code: state ?? "unknown",
      timeout: state !== undefined && TIMEOUTS.includes(state),
    };
  },
  sampling: {
    kind: "blocks",
    clause: (percent) =>
      sql`TABLESAMPLE SYSTEM (${param(percent)}::real) REPEATABLE (${int(SAMPLE_SEED)})`,
  },
  ordered: (column, value) =>
    column.enumLabels === null ? value : AsType(column, value),
  length: (text) => sql`length(${text})`,
  bytes: (value) => sql`octet_length(${value})`,
  month: (instant) => sql`to_char(${instant} AT TIME ZONE 'UTC', 'YYYY-MM')`,
};

/** External mode on PostgreSQL. */
export const EXTERNAL: ExternalSyntax = {
  engine: "postgresql",
  catalog: EXTERNAL_CATALOG,
  types: EXTERNAL_TYPES,
  measures: MEASURES,
  failure: Failure,
};
