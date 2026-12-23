import type { ErrorSyntax, Failure } from "../error-types";
import { IsNumber } from "../../implementations/database/guards";

/** The primary result codes of SQLite, which the low byte of an extended one repeats. */
const BUSY = 5;
const LOCKED = 6;
const PRIMARY_CODE = 0xff;

const CONSTRAINT_PRIMARY_KEY = 1555;
const CONSTRAINT_UNIQUE = 2067;
const DUPLICATES: readonly number[] = [
  CONSTRAINT_PRIMARY_KEY,
  CONSTRAINT_UNIQUE,
];

/** SQLite's own code for a failure, or nothing for an error that is not its. */
export function CodeOf(error: Error): number | undefined {
  return "errcode" in error && IsNumber(error.errcode)
    ? error.errcode
    : undefined;
}

/** Whether another connection held what the statement needed, so it changed nothing and can run again. */
export function IsBusy(error: Error): boolean {
  const code = CodeOf(error);
  return code !== undefined && [BUSY, LOCKED].includes(code & PRIMARY_CODE);
}

/** What a refused row repeats: `index '<name>'` for an index over expressions, else its columns. */
const REFUSED = /^UNIQUE constraint failed: (?:index '(.*)'|(.*))$/s;

/** A column as the message names it, after its table and a dot. */
function ColumnIn(named: string): string {
  return named.slice(named.lastIndexOf(".") + 1);
}

export const ERRORS: ErrorSyntax = {
  classify(error): Failure {
    const code = CodeOf(error);
    if (code === undefined) {
      return { kind: "connection" };
    }
    if (IsBusy(error)) {
      return { kind: "lockWait" };
    }
    return { kind: DUPLICATES.includes(code) ? "duplicate" : "server" };
  },
  duplicated(error) {
    const [, index = "", columns] = REFUSED.exec(error.message) ?? [];
    return {
      index,
      columns: columns?.split(", ").map(ColumnIn),
      isPrimary: CodeOf(error) === CONSTRAINT_PRIMARY_KEY,
    };
  },
  unanswered: IsBusy,
};
