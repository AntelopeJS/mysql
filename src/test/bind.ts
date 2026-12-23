import { DIALECTS } from "../dialect";
import { Bind as BindAs, type Bound, type Sql } from "../statement";

/** A statement as the MySQL family spells it, which is the spelling most specs read. */
export function Bind(
  statement: Sql,
  spelling = DIALECTS.mysql.spelling,
): Bound {
  return BindAs(statement, spelling);
}
