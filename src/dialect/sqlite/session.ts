import type { SessionSyntax } from "../types";
import { sql } from "../../statement";

/**
 * SQLite has no named locks and needs none here: a transaction holds the database's one write lock
 * from its first statement, and an index is built in a single statement.
 */
export const SESSION: SessionSyntax = {
  lockName: (purpose, scope) => `${purpose}:${scope}`,
  acquireLock: () => sql`SELECT 1 AS acquired`,
  releaseLock: () => sql`SELECT 1 AS released`,
};
