import type { Dialect } from "../../dialect";
import type { JsonKind } from "../../dialect/sql-types";
import { type Sql, sql } from "../../statement";
import { AsJson } from "./readings";
import type { BuiltList, Compiled } from "./sql";
import { ArrayOf, type SqlType } from "./types";

/**
 * An operand of a stage that reads the inside of a JSON value of the `expected` kind, and the test
 * of that kind. A path or a walk over the wrong kind reads a scalar as a one-element list and an
 * object as its own member. A list another stage built has its own test, so the stage reads the list
 * once rather than once more to test it.
 */
export function Expected(
  dialect: Dialect,
  value: Compiled,
  expected: JsonKind,
): BuiltList {
  if (expected === "array" && value.built) {
    return value.built;
  }
  const json = AsJson(dialect, value).sql;
  return { sql: json, when: dialect.sql.json.is(json, [expected]) };
}

/**
 * Yields SQL NULL rather than an error or a wrong answer where the operand is not of the kind its
 * stage expects. The test is NULL for SQL NULL, so the same `CASE` also carries a NULL operand
 * through.
 */
export function Guarded({ when }: BuiltList, body: Sql): Sql {
  return sql`(CASE WHEN ${when} THEN ${body} END)`;
}

/** The list of `elem` a stage builds from its operand, an array wherever the operand's test holds. */
export function GuardedList(
  operand: BuiltList,
  list: Sql,
  elem: SqlType,
): Compiled {
  return {
    sql: Guarded(operand, list),
    type: ArrayOf(elem),
    built: { sql: list, when: operand.when },
  };
}
