import { tracingChannel } from "node:diagnostics_channel";

import type { Dialect } from "./dialect";
import type { HeldConnection } from "./driver";
import { Bind, type Sql, sql } from "./statement";

/** What every event of the `antelopejs.database.statement` tracing channel carries. */
export interface StatementDiagnostics {
  /** The id of the engine's dialect, such as `postgres`. */
  readonly system: string;
  /** The statement as the engine spells it: a placeholder stands for each bound value, so it holds no caller data. */
  readonly text: string;
}

/**
 * Publishes each statement the module sends, from the moment a connection takes it until the server
 * answered. The `result` Node adds to its events holds the rows read.
 */
export const Statements = tracingChannel<
  StatementDiagnostics,
  StatementDiagnostics
>("antelopejs.database.statement");

export function Publish<T>(
  { id, spelling }: Dialect,
  statement: Sql,
  run: () => Promise<T>,
): Promise<T> {
  return Statements.hasSubscribers
    ? Statements.tracePromise(run, {
        system: id,
        text: Bind(statement, spelling).sql,
      })
    : run();
}

/**
 * The same connection, publishing the statements it runs while anything listens. A cursor publishes its
 * open and none of its batches.
 */
export function Published(
  connection: HeldConnection,
  dialect: Dialect,
): HeldConnection {
  if (!Statements.hasSubscribers) {
    return connection;
  }
  const { interrupt, limit } = connection;
  return {
    id: connection.id,
    read: (statement) =>
      Publish(dialect, statement, () => connection.read(statement)),
    write: (statement) =>
      Publish(dialect, statement, () => connection.write(statement)),
    apply: (statement) =>
      Publish(dialect, statement, () => connection.apply(statement)),
    stream: (statement, batchSize) =>
      Publish(dialect, statement, () =>
        connection.stream(statement, batchSize),
      ),
    prepares: (statement) => connection.prepares(statement),
    begin: (isolation) => connection.begin(isolation),
    commit: () => Publish(dialect, sql`COMMIT`, () => connection.commit()),
    rollback: () => connection.rollback(),
    interrupt: interrupt && (() => interrupt.call(connection)),
    limit: limit && ((timeoutMs) => limit.call(connection, timeoutMs)),
    release: () => connection.release(),
    destroy: () => connection.destroy(),
  };
}
