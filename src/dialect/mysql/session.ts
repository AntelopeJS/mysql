import { createHash } from "node:crypto";

import type { SessionSyntax } from "../types";
import type { Flavour } from "./flavour";
import { type Sql, join, lit, sql } from "../../statement";
import { MAX_IDENTIFIER_CHARS } from "./spelling";

/**
 * Strict for every table, so a value a column cannot hold fails its statement; no zero dates. Left
 * out on purpose: `NO_BACKSLASH_ESCAPES` (string literals escape backslashes), `PIPES_AS_CONCAT`
 * (`||` stays OR and is never emitted), `ANSI_QUOTES` (identifiers are backticked) and
 * `ONLY_FULL_GROUP_BY`.
 */
const SQL_MODE =
  "STRICT_ALL_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,NO_ENGINE_SUBSTITUTION";

/** Server messages that are parsed for a key or column name stay in English whatever the server's language. */
const MESSAGES = "en_US";

const UTC = "+00:00";

/**
 * Applies to the next transaction only, so the session's own level is untouched. READ COMMITTED
 * takes no gap locks, which at REPEATABLE READ make two writers of different missing keys wait on
 * each other.
 */
export const READ_COMMITTED = sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`;

const LOCK_VENDOR = "ajs";
const LOCK_SEPARATOR = ":";
const LOCK_DIGEST_CHARS = 40;
const LOCK_PURPOSE = /^[a-z]+$/;
const LOCK_PURPOSE_MAX_CHARS =
  MAX_IDENTIFIER_CHARS -
  LOCK_VENDOR.length -
  2 * LOCK_SEPARATOR.length -
  LOCK_DIGEST_CHARS;

/** The module options a session pin depends on. */
interface SessionSettings {
  /** Becomes the session's read timeout; unset leaves the server's. */
  readonly statementTimeoutMs?: number;
}

/** What every connection of the family runs before its first use, and the limits that shape plans. */
export interface FamilySession extends SessionSyntax {
  /**
   * The one statement that pins a new connection: UTC, utf8mb4 with the binary NO PAD collation,
   * strict mode without `NO_BACKSLASH_ESCAPES`, `PIPES_AS_CONCAT` or `ANSI_QUOTES`, English server
   * messages, and {@link Flavour.pinned}.
   */
  pin(settings: SessionSettings): Sql;
  /** Sets the session's read timeout to `ms`, where 0 leaves reads unbounded. */
  statementTimeout(ms: number): Sql;
  /**
   * The statement, free of the read timeout where it writes or changes a table: MySQL's timeout
   * bounds `SELECT` alone, and MariaDB's bounds every statement unless one lifts it for itself.
   */
  uncapped(statement: Sql): Sql;
  /** The binary, NO PAD collation of every text column, literal and bound parameter. */
  readonly binaryCollation: string;
}

function Pin(flavour: Flavour, settings: SessionSettings): Sql {
  const assignments = [
    sql`NAMES utf8mb4 COLLATE ${lit(flavour.binaryCollation)}`,
    sql`time_zone = ${lit(UTC)}`,
    sql`sql_mode = ${lit(SQL_MODE)}`,
    sql`lc_messages = ${lit(MESSAGES)}`,
    ...flavour.pinned,
  ];
  if (settings.statementTimeoutMs !== undefined) {
    assignments.push(flavour.readTimeout(settings.statementTimeoutMs));
  }
  return sql`SET ${join(assignments, sql`, `)}`;
}

function LockName(purpose: string, scope: string): string {
  if (!LOCK_PURPOSE.test(purpose) || purpose.length > LOCK_PURPOSE_MAX_CHARS) {
    throw new Error(
      `Lock purpose '${purpose}' must be lowercase letters, at most ${LOCK_PURPOSE_MAX_CHARS} of them`,
    );
  }
  const digest = createHash("sha256")
    .update(scope)
    .digest("hex")
    .slice(0, LOCK_DIGEST_CHARS);
  return [LOCK_VENDOR, purpose, digest].join(LOCK_SEPARATOR);
}

export function SessionOf(flavour: Flavour): FamilySession {
  return {
    pin: (settings) => Pin(flavour, settings),
    statementTimeout: (ms) => sql`SET SESSION ${flavour.readTimeout(ms)}`,
    uncapped: (statement) => flavour.uncapped(statement),
    binaryCollation: flavour.binaryCollation,
    lockName: LockName,
    acquireLock: (name) => sql`SELECT GET_LOCK(${lit(name)}, 0) AS acquired`,
    releaseLock: (name) => sql`SELECT RELEASE_LOCK(${lit(name)}) AS released`,
  };
}
