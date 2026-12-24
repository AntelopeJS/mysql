import type { LogicSyntax } from "./sql-types";
import { sql } from "../statement";

/** Conditions and booleans on an engine where a condition is a value. */
export const BOOLEAN_LOGIC: LogicSyntax = {
  truth: (condition) => condition,
  decided: (condition) => condition,
  holds: (value) => value,
  certain: (condition) => sql`COALESCE(${condition}, FALSE)`,
  untrue: (condition) => sql`(${condition} IS NOT TRUE)`,
  always: sql`TRUE`,
  never: sql`FALSE`,
};
