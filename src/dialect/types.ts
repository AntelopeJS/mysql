import type { Spelling, Sql } from "../statement";
import type { SqlType } from "../implementations/database/types";
import type { CompilerSyntax } from "./sql-types";
import type { ErrorSyntax } from "./error-types";
import type { CatalogSyntax, DdlSyntax } from "./ddl";
import type { ExternalSyntax } from "./external";
import type { CaptureSyntax } from "./capture";
import type { NamingSyntax } from "./names";
import type { IndexSyntax } from "./index-types";

/**
 * The only thing the compiler, the planners and the runtimes know about an engine.
 *
 * Every member is a pure function from values to {@link Sql} or a constant, with no I/O, so a
 * dialect is tested without a server. Algorithms that are the same on every engine stay in the
 * shared code; a member exists only where the engine's SQL differs, and its name says what it
 * means, not how it is spelled. Later units add the JSON, DDL, catalog, capture and error members
 * beside the code that calls them.
 */
export interface Dialect {
  readonly id: string;
  /** The engine's name as a person reads it, in the module's log. */
  readonly name: string;
  /** How the engine writes an identifier, a literal and a placeholder. */
  readonly spelling: Spelling;
  readonly names: NamingSyntax;
  readonly indexes: IndexSyntax;
  readonly session: SessionSyntax;
  readonly sql: SqlSyntax;
  readonly errors: ErrorSyntax;
  readonly ddl: DdlSyntax;
  readonly catalog: CatalogSyntax;
  readonly external: ExternalSyntax;
  readonly capture: CaptureSyntax;
}

/** The engine's named locks, which convergence takes turns by. */
export interface SessionSyntax {
  /** A lock name for a purpose and a scope, within the engine's name limit whatever the scope. */
  lockName(purpose: string, scope: string): string;
  /** Takes a named session lock without waiting; answers one row with `acquired` 1 or 0. */
  acquireLock(name: string): Sql;
  /** Releases a named session lock this session holds. */
  releaseLock(name: string): Sql;
}

/** Expression fragments. The compiler never spells an engine type or a quoting rule itself. */
export interface SqlSyntax extends CompilerSyntax {
  quote(identifier: string): Sql;
  /** The column type a value of this type is stored in. */
  physical(type: SqlType): Sql;
}
