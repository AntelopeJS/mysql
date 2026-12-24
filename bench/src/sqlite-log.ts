import { type SQLInputValue, StatementSync } from "node:sqlite";

import type { LoggedStatement } from "./engine";

const CALLS = ["all", "get", "run"] as const;

/** One of {@link CALLS}, called on a statement. */
type Call = (
  this: StatementSync,
  ...values: SQLInputValue[]
) => ReturnType<StatementSync[(typeof CALLS)[number]]>;

function IsCall(value: unknown): value is Call {
  return typeof value === "function";
}

/**
 * Logs each statement this process runs through `node:sqlite` from now on, with its bound values and
 * the time SQLite took, into the list it answers. SQLite runs in the process of its caller, so no
 * server keeps such a log.
 */
export function LogStatements(): readonly LoggedStatement[] {
  const logged: LoggedStatement[] = [];
  for (const name of CALLS) {
    const own = Object.getOwnPropertyDescriptor(StatementSync.prototype, name);
    const call: unknown = own?.value;
    if (!IsCall(call)) {
      throw new Error(`node:sqlite has no StatementSync.${name}`);
    }
    Object.defineProperty(StatementSync.prototype, name, {
      ...own,
      value(this: StatementSync, ...values: SQLInputValue[]) {
        const startedAt = performance.now();
        const answer = call.call(this, ...values);
        const endedAt = performance.now();
        logged.push({
          at: performance.timeOrigin + endedAt,
          text: this.expandedSQL,
          serverMs: endedAt - startedAt,
        });
        return answer;
      },
    });
  }
  return logged;
}
