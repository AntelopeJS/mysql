import type { ErrorSyntax, Failure } from "../error-types";
import { ServerErrorOf } from "./server-error";

export const UNIQUE_VIOLATION = "23505";
export const LOCK_NOT_AVAILABLE = "55P03";
export const DEADLOCK_DETECTED = "40P01";
export const QUERY_CANCELED = "57014";
const RESOURCES_CLASS = "53";

const FAILURES: ReadonlyMap<string, Failure> = new Map([
  [UNIQUE_VIOLATION, { kind: "duplicate" }],
  [LOCK_NOT_AVAILABLE, { kind: "lockWait" }],
  [DEADLOCK_DETECTED, { kind: "deadlock" }],
]);

/** The errors by which the server says it could not take a statement up, whatever the account may do. */
const UNANSWERED: ReadonlySet<string> = new Set([
  LOCK_NOT_AVAILABLE,
  DEADLOCK_DETECTED,
  QUERY_CANCELED,
]);

/**
 * The key a refused row repeats, as the detail of the error starts by listing it, whatever language
 * the server words the rest in. No declared index keys on these two columns under another name than
 * its own, so once no declared index has the constraint's name, they are the primary key.
 */
const PRIMARY_KEY_DETAIL = /^[^(]*\(_instance, _id\)=\(/;

export const ERRORS: ErrorSyntax = {
  classify(error) {
    const server = ServerErrorOf(error);
    return server
      ? (FAILURES.get(server.state) ?? { kind: "server" })
      : { kind: "connection" };
  },
  duplicated(error) {
    const { constraint = "", detail = "" } = ServerErrorOf(error) ?? {};
    return { index: constraint, isPrimary: PRIMARY_KEY_DETAIL.test(detail) };
  },
  unanswered(error) {
    const server = ServerErrorOf(error);
    return (
      server !== undefined &&
      (UNANSWERED.has(server.state) || server.state.startsWith(RESOURCES_CLASS))
    );
  },
};
