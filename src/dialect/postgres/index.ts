import type { ExternalSyntax } from "../external";
import type { Dialect } from "../types";
import { ident } from "../../statement";
import { CAPTURE } from "./capture";
import { CATALOG } from "./catalog";
import { DDL } from "./ddl";
import { ERRORS } from "./errors";
import { INDEXES } from "./indexes";
import { NAMES } from "./names";
import { SESSION } from "./session";
import { SPELLING } from "./spelling";
import { JSON_SYNTAX } from "./sql-json";
import { ROWS } from "./sql-rows";
import { SCALAR } from "./sql-scalar";
import { TIME } from "./sql-time";
import { PhysicalType } from "./sql-types";
import { Unported } from "./unported";
import { WRITES } from "./writes";

/** PostgreSQL. */
export const postgres: Dialect = {
  id: "postgres",
  name: "PostgreSQL",
  spelling: SPELLING,
  names: NAMES,
  indexes: INDEXES,
  session: SESSION,
  sql: {
    quote: ident,
    physical: PhysicalType,
    json: JSON_SYNTAX,
    scalar: SCALAR,
    time: TIME,
    rows: ROWS,
    writes: WRITES,
  },
  errors: ERRORS,
  ddl: DDL,
  catalog: CATALOG,
  get external(): ExternalSyntax {
    return Unported("external mode");
  },
  capture: CAPTURE,
};
