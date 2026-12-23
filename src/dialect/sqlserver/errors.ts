import type { DuplicatedKey, ErrorSyntax, Failure } from "../error-types";
import { IsNumber } from "../../implementations/database/guards";
import { type Sql, lit, sql } from "../../statement";
import { CodeOf } from "../probe";

export const DUPLICATE_IN_INDEX = 2601;
export const DUPLICATE_IN_CONSTRAINT = 2627;
const CONVERSION_FAILED = 245;
export const DEADLOCK_VICTIM = 1205;
export const LOCK_TIMEOUT = 1222;
const NO_MEMORY = 701;
const NO_MEMORY_IN_TIME = 8645;
const AZURE_LIMITS = [10928, 10929];

/** The errors by which the server says it could not take a statement up, whatever the account may do. */
const UNANSWERED: ReadonlySet<number> = new Set([
  DEADLOCK_VICTIM,
  LOCK_TIMEOUT,
  NO_MEMORY,
  NO_MEMORY_IN_TIME,
  ...AZURE_LIMITS,
]);

const FAILURES: ReadonlyMap<number, Failure> = new Map([
  [DUPLICATE_IN_INDEX, { kind: "duplicate" }],
  [DUPLICATE_IN_CONSTRAINT, { kind: "duplicate" }],
  [DEADLOCK_VICTIM, { kind: "deadlock" }],
  [LOCK_TIMEOUT, { kind: "lockWait" }],
]);

/** What the client says of a statement it asked the server to stop, and the server stopped. */
const STOPPED: ReadonlySet<string> = new Set(["ECANCEL", "ETIMEOUT"]);

/** The number the server gave the error; absent where the client failed before the server answered. */
export function ServerNumberOf(error: Error): number | undefined {
  return "number" in error && IsNumber(error.number) ? error.number : undefined;
}

/** Whether the statement was stopped, by a caller or by its time limit, and rolled back. */
export function IsStopped(error: Error): boolean {
  const code = CodeOf(error);
  return code !== undefined && STOPPED.has(code);
}

/** What an error quotes, in order. Read off the quotes, not the words, which follow the login's language. */
export function Quoted(error: Error): string[] {
  return [...error.message.matchAll(/'((?:[^']|'')*)'/g)].map(
    ([, name]) => name,
  );
}

const TOO_WIDE = "antelopejs:too-wide:";

/**
 * An expression that fails the statement with an error naming the column. The server cuts a value
 * that is too wide for a computed column without a word, and no other error an expression can raise
 * carries a text of the module's.
 */
export function TooWideFor(column: string): Sql {
  return sql`CAST(CAST(${lit(`${TOO_WIDE}${column}`)} AS int) AS nvarchar(1))`;
}

/** 2601 names the table, then the index; 2627 names the constraint, then the table. */
function Duplicated(error: Error): DuplicatedKey {
  const isConstraint = ServerNumberOf(error) === DUPLICATE_IN_CONSTRAINT;
  return {
    index: Quoted(error)[isConstraint ? 0 : 1] ?? "",
    isPrimary: isConstraint,
  };
}

export const ERRORS: ErrorSyntax = {
  classify(error) {
    const number = ServerNumberOf(error);
    if (number === undefined) {
      return { kind: IsStopped(error) ? "server" : "connection" };
    }
    if (number === CONVERSION_FAILED) {
      const marker = Quoted(error).find((text) => text.startsWith(TOO_WIDE));
      return marker === undefined
        ? { kind: "server" }
        : { kind: "tooLong", column: marker.slice(TOO_WIDE.length) };
    }
    return FAILURES.get(number) ?? { kind: "server" };
  },
  duplicated: Duplicated,
  unanswered(error) {
    const number = ServerNumberOf(error);
    return number !== undefined && UNANSWERED.has(number);
  },
};
