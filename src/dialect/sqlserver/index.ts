import type { Dialect } from "../types";
import { ident } from "../../statement";
import { CAPTURE } from "./capture";
import { CATALOG } from "./catalog";
import { DdlOf } from "./ddl";
import { ERRORS } from "./errors";
import { EXTERNAL } from "./external";
import { INDEXES } from "./indexes";
import { NAMES } from "./names";
import { REGEXP } from "./regexp";
import { SESSION } from "./session";
import { SPELLING } from "./spelling";
import { JSON_SYNTAX } from "./sql-json";
import { ROWS } from "./sql-rows";
import { SCALAR } from "./sql-scalar";
import { TIME } from "./sql-time";
import { PhysicalType } from "./sql-types";
import { WRITES } from "./writes";

/** What tells one server or database from another in the statements it takes. */
interface Variation {
  /** Whether an index is built while others write to its table. */
  readonly online: boolean;
  /** Whether the database knows regular expressions. */
  readonly matchesPatterns: boolean;
}

/** SQL Server, as the server and the database at hand speak it. */
export function SqlServerOf({ online, matchesPatterns }: Variation): Dialect {
  return {
    id: "sqlserver",
    name: "SQL Server",
    spelling: SPELLING,
    names: NAMES,
    indexes: INDEXES,
    session: SESSION,
    sql: {
      quote: ident,
      physical: PhysicalType,
      json: JSON_SYNTAX,
      scalar: matchesPatterns ? { ...SCALAR, regex: REGEXP } : SCALAR,
      time: TIME,
      rows: ROWS,
      writes: WRITES,
    },
    errors: ERRORS,
    ddl: DdlOf({ online }),
    catalog: CATALOG,
    external: EXTERNAL,
    capture: CAPTURE,
  };
}

/** The statements every supported server and database takes. */
export const sqlserver = SqlServerOf({ online: false, matchesPatterns: false });
