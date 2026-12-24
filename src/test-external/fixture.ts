/** Rows of the table above the sampling threshold, whose size a server only estimates. */
export const BIG_EVENTS_ROWS = 1_100_000;

/** The password of the account the module reads the client's database with. */
export const READER_PASSWORD = "reader";

/**
 * The client's database of an engine: created by its owner before the module constructs, and never
 * by the adapter. Every value is derived from the row number, so a test can state its expected
 * answer as a native query over the same rows.
 */
export interface ClientDatabase {
  readonly database: string;
  /** The account the module connects with. */
  readonly user: string;
  /** What the server's administrator runs first, from a database of its own. */
  readonly create: readonly string[];
  /** What the owner then runs in the client's database, on one connection. */
  readonly fill: readonly string[];
}
