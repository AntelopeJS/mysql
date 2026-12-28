import path from "node:path";

/** What a project may set of the connections to a SQLite file. */
export interface SqlitePoolSettings {
  /**
   * How long a write waits for the one another connection or another process is running, in
   * milliseconds, before it fails. Defaults to 10000.
   */
  readonly lockTimeoutMs?: number;
  /** How many cursors and transactions may hold a connection of their own at once. Defaults to 10. */
  readonly connectionLimit?: number;
}

const MEMORY = ":memory:";
const SCHEME = /^(?:sqlite|file):/i;
const AUTHORITY = "//";
const DEFAULT_LOCK_TIMEOUT_MS = 10_000;
export const DEFAULT_CONNECTION_LIMIT = 10;

/** Where a database is: a file of this machine, or the memory of this process alone. */
export type Location =
  | { readonly kind: "memory" }
  | { readonly kind: "file"; readonly file: string };

/**
 * What a URL names: `sqlite::memory:`, or a file whose path follows the scheme, with or without
 * `//`. A path that starts with no `/` is read from the working directory of the process.
 */
export function LocationOf(url: string): Location {
  const [named] = url.replace(SCHEME, "").split(/[?#]/, 1);
  const place = named.startsWith(AUTHORITY)
    ? named.slice(AUTHORITY.length)
    : named;
  if (place === MEMORY) {
    return { kind: "memory" };
  }
  if (place === "") {
    throw new Error(
      `The URL '${url}' names no file: write sqlite:<path>, or sqlite:${MEMORY} for a database that ends with the process`,
    );
  }
  return { kind: "file", file: path.resolve(decodeURIComponent(place)) };
}

const COUNTS: readonly (keyof SqlitePoolSettings)[] = [
  "lockTimeoutMs",
  "connectionLimit",
];

/** Refuses a setting SQLite has no use for by name, since one accepted and never applied reads as applied. */
export function AssertPoolSettings(
  url: string,
  pool: SqlitePoolSettings,
): void {
  LocationOf(url);
  for (const [name, value] of Object.entries(pool)) {
    const known = COUNTS.find((count) => count === name);
    if (!known) {
      throw new Error(
        `pool.${name} cannot be set on SQLite, which takes ${COUNTS.join(" and ")}`,
      );
    }
    if (
      value !== undefined &&
      (!Number.isSafeInteger(value) || Number(value) < 1)
    ) {
      throw new Error(
        `pool.${name} must be a positive safe integer, received ${String(value)}`,
      );
    }
  }
}

export function LockTimeoutMs({ lockTimeoutMs }: SqlitePoolSettings): number {
  return lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
}
