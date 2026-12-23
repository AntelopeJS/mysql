import { type Sql, sql } from "../../statement";
import type { SqlType } from "../../implementations/database/types";

const PHYSICAL_TYPES: Record<SqlType["kind"], Sql> = {
  text: sql`text`,
  float: sql`double precision`,
  bool: sql`boolean`,
  timestamp: sql`timestamptz`,
  array: sql`jsonb`,
  json: sql`jsonb`,
};

/** The column type a value of this type is stored in. */
export function PhysicalType(type: SqlType): Sql {
  return PHYSICAL_TYPES[type.kind];
}
