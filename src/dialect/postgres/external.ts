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
import { ServerErrorOf } from "./server-error";

const LOCK_TIMEOUT_MS = 1000;
const SAMPLE_SEED = 42;

const FOREIGN_KEY_VIOLATION = "23503";

const FAILURES: ReadonlyMap<string, ExternalFailureKind> = new Map([
  ["23502", "missing"],
  [UNIQUE_VIOLATION, "duplicate"],
  [FOREIGN_KEY_VIOLATION, "reference"],
  ["23514", "check"],
  ["42501", "forbidden"],
]);

/** What the detail of a foreign key violation says when the row it refuses is the one others reference. */
const STILL_REFERENCED = "is still referenced";

const TIMEOUTS: readonly string[] = [QUERY_CANCELED, LOCK_NOT_AVAILABLE];

function Failure(error: Error): ExternalFailure | undefined {
  const server = ServerErrorOf(error);
  const kind = server && FAILURES.get(server.state);
  if (!server || !kind) {
    return undefined;
  }
  const isReferenced =
    server.state === FOREIGN_KEY_VIOLATION &&
    server.detail?.includes(STILL_REFERENCED) === true;
  return {
    kind: isReferenced ? "referenced" : kind,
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
