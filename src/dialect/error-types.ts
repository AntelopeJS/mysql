/**
 * What a driver error means, in the terms the write paths act on.
 *
 * - `duplicate`: a unique key refused the row; {@link ErrorSyntax.duplicated} tells which.
 * - `tooLong`: a value is wider than its column; `column` names the column.
 * - `deadlock`: the server rolled the transaction back to break a deadlock, which let the other
 *   transaction through, so running it again soon succeeds.
 * - `lockWait`: the transaction waited the server's whole lock wait timeout for a row.
 * - `binlogFormat`: the server's binary log takes statements (`binlog_format = STATEMENT`), which
 *   InnoDB cannot log a write at READ COMMITTED in; the statement did not apply.
 * - `server`: any other error the server answered; the statement did not apply.
 * - `connection`: the connection failed, so whether the statement applied is unknown.
 */
export type Failure =
  | { readonly kind: "tooLong"; readonly column: string }
  | {
      readonly kind:
        | "duplicate"
        | "deadlock"
        | "lockWait"
        | "binlogFormat"
        | "server"
        | "connection";
    };

/** The key a `duplicate` failure refused a row for. */
export interface DuplicatedKey {
  /** The index's name, as the catalog holds it. */
  readonly index: string;
  /** The columns of the key, on an engine that names them rather than an index over nothing else. */
  readonly columns?: readonly string[];
  /** Whether it is the table's primary key, where no declared index has that name. */
  readonly isPrimary: boolean;
}

export interface ErrorSyntax {
  classify(error: Error): Failure;
  /** The key of `table` a `duplicate` failure names. */
  duplicated(error: Error, table: string): DuplicatedKey;
  /**
   * Whether the server answered that it could not take up a statement at all, rather than that it
   * would not take it from the account: a cap on prepared statements or on the account's use,
   * memory, a lock it could not take, or an interrupted statement.
   */
  unanswered(error: Error): boolean;
}
