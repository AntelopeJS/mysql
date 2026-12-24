import type { LogicSyntax } from "../sql-types";
import { sql } from "../../statement";

const TRUE = sql`CAST(1 AS bit)`;
const FALSE = sql`CAST(0 AS bit)`;

/** A condition is no value to SQL Server, and a `bit` no condition. */
export const LOGIC: LogicSyntax = {
  truth: (condition) =>
    sql`(CASE WHEN ${condition} THEN ${TRUE} WHEN NOT (${condition}) THEN ${FALSE} END)`,
  decided: (condition) =>
    sql`(CASE WHEN ${condition} THEN ${TRUE} ELSE ${FALSE} END)`,
  holds: (value) => sql`(${value} = 1)`,
  certain: (condition) => sql`(CASE WHEN ${condition} THEN 1 ELSE 0 END = 1)`,
  untrue: (condition) => sql`(CASE WHEN ${condition} THEN 0 ELSE 1 END = 1)`,
  always: sql`(1 = 1)`,
  never: sql`(1 = 0)`,
};
