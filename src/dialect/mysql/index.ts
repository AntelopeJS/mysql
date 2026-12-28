import type { Dialect } from "../types";
import { type Flavour, MYSQL } from "./flavour";
import { SPELLING } from "./spelling";
import { NAMES } from "./names";
import { IndexesOf } from "./indexes";
import { type FamilySession, SessionOf } from "./session";
import { SqlCoreOf } from "./sql-core";
import { JsonOf } from "./sql-json";
import { ScalarOf } from "./sql-scalar";
import { TimeOf } from "./sql-time";
import { RowsOf } from "./sql-rows";
import { WritesOf } from "./writes";
import { errors } from "./errors";
import { DdlOf, type FamilySql } from "./ddl";
import { CatalogOf } from "./catalog";
import { ExternalOf } from "./external";
import { CaptureOf, type FamilyCapture } from "./capture";

export type {
  CatalogType,
  EscapedKeys,
  Flavour,
  Held,
  MemberPath,
} from "./flavour";
export { SPELLING } from "./spelling";

/** A dialect of the MySQL family, with the session its own driver and probe pin, and its numbered log. */
export interface MysqlDialect extends Dialect {
  readonly session: FamilySession;
  readonly capture: FamilyCapture;
}

/** The dialect of an engine of the MySQL family, from what it spells its own way. */
export function FamilyDialect(flavour: Flavour): MysqlDialect {
  const sql: FamilySql = {
    ...SqlCoreOf(flavour),
    json: JsonOf(flavour),
    scalar: ScalarOf(flavour),
    time: TimeOf(flavour),
    rows: RowsOf(flavour),
    writes: { ...WritesOf(flavour), answersInserts: flavour.returning },
  };
  return {
    id: flavour.id,
    name: flavour.name,
    spelling: SPELLING,
    names: NAMES,
    indexes: IndexesOf(flavour),
    session: SessionOf(flavour),
    sql,
    errors,
    ddl: DdlOf(flavour, sql),
    catalog: CatalogOf(flavour),
    external: ExternalOf(flavour),
    capture: CaptureOf(flavour, sql),
  };
}

/** MySQL 8.4 LTS and 9.7 LTS. */
export const mysql = FamilyDialect(MYSQL);
