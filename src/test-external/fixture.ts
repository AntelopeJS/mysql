/** Rows of the table above the sampling threshold, whose size a server only estimates. */
export const BIG_EVENTS_ROWS = 1_100_000;

/**
 * One `big_events` row in this many is a `refund`: too many in the table for a value to be folded,
 * and too few in its sample to be named.
 */
export const BIG_EVENTS_REFUND_EVERY = 20_000;

/** The password of the account the module reads the client's database with. */
export const READER_PASSWORD = "reader";

/** The shared tables the external suite writes; every other relation stays readable only. */
export const WRITABLE_TABLES: readonly string[] = [
  "w_accounts",
  "w_items",
  "w_serial",
  "w_lines",
  "w_events",
  "w_big",
  "w_defaults",
  "w_pairs",
];

/** The row numbers `1..n`, which every generated table derives its values from. */
export function Series(n: number): string {
  return `WITH RECURSIVE seq (g) AS (SELECT 1 UNION ALL SELECT g + 1 FROM seq WHERE g < ${n})`;
}

/** `url` with `change` applied to its parsed `URL`. */
export function Altered(url: string, change: (target: URL) => void): string {
  const target = new URL(url);
  change(target);
  return target.toString();
}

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
