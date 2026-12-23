import { type Sql, sql } from "../../statement";
import type { SqlType } from "../../implementations/database/types";
import { BINARY } from "./text";

/**
 * JSON is text on every version: 2017 to 2022 have no type of their own for it. Its column has the
 * older of the two collations that compare by UTF-16 unit, which tells it from a text's in the
 * catalog and compares the same.
 */
const JSON_TEXT = sql`nvarchar(max) COLLATE Latin1_General_BIN2`;

const PHYSICAL_TYPES: Record<SqlType["kind"], Sql> = {
  text: sql`nvarchar(max) ${BINARY}`,
  float: sql`float`,
  bool: sql`bit`,
  timestamp: sql`datetime2(3)`,
  array: JSON_TEXT,
  json: JSON_TEXT,
};

/** The column type a value of this type is stored in. */
export function PhysicalType(type: SqlType): Sql {
  return PHYSICAL_TYPES[type.kind];
}
