import { mysql } from "./mysql";
import { mariadb } from "./mariadb";
import { postgres } from "./postgres";
import { sqlite } from "./sqlite";
import { sqlserver } from "./sqlserver";

export type { Dialect } from "./types";
export type { NamingSyntax, TableName } from "./names";
export type {
  BackfillSyntax,
  DdlFailure,
  InstancesTable,
  ObservedColumn,
  ObservedIndex,
  ObservedTable,
  RetypedColumn,
  RowKey,
} from "./ddl";
export type { CapturedColumn, ChangeOperation } from "./capture";

/**
 * The one list of engines. A new engine is one entry here and one directory beside `mysql/`; no
 * compiler, planner or runtime file names an engine. MariaDB is MySQL's family, so its directory
 * holds only what it spells its own way.
 */
export const DIALECTS = {
  postgres,
  mysql,
  mariadb,
  sqlite,
  sqlserver,
} as const;

export type DialectId = keyof typeof DIALECTS;

/** Every engine's name, for a message about a server no configuration or answer has identified. */
export const ANY_ENGINE = new Intl.ListFormat("en", {
  type: "disjunction",
}).format(Object.values(DIALECTS).map(({ name }) => name));

const MARIADB_MARKER = /mariadb/i;

/** Whether a name is one of {@link DIALECTS}. */
export function IsDialectId(id: string): id is DialectId {
  return Object.hasOwn(DIALECTS, id);
}

/**
 * The dialect for a server of the MySQL family, from `SELECT VERSION()`: a version naming MariaDB
 * is MariaDB, anything else is MySQL.
 */
export function DetectDialect(version: string): "mysql" | "mariadb" {
  return MARIADB_MARKER.test(version) ? "mariadb" : "mysql";
}
