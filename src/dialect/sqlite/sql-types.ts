import { type Sql, sql } from "../../statement";
import type { SqlType } from "../../implementations/database/types";

/**
 * The declared type of each column. SQLite takes any name and reads an affinity off the words in it,
 * so a name says what the column holds and still stores a text as text and an instant as an integer.
 */
const PHYSICAL_TYPES: Record<SqlType["kind"], Sql> = {
  text: sql`text`,
  float: sql`real`,
  bool: sql`boolean_int`,
  timestamp: sql`epoch_ms_int`,
  array: sql`json_text`,
  json: sql`json_text`,
};

/** The column type a value of this type is stored in. */
export function PhysicalType(type: SqlType): Sql {
  return PHYSICAL_TYPES[type.kind];
}
