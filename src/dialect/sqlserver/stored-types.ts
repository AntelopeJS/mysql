import { Bind } from "../../statement";
import {
  BOOL,
  FLOAT,
  OPAQUE,
  type SqlType,
  TEXT,
  TIMESTAMP,
} from "../../implementations/database/types";
import { SPELLING } from "./spelling";
import { PhysicalType } from "./sql-types";

/** The key columns `_id` and `_instance`, text of a bounded width rather than a field's type. */
const BOUNDED_TEXT = /^nvarchar\(\d+\)/;

/** Each type the module gives a column it stores, as the catalog spells it. */
const STORED: ReadonlyMap<string, SqlType> = new Map(
  [TEXT, FLOAT, BOOL, TIMESTAMP, OPAQUE].map((type) => [
    Bind(PhysicalType(type), SPELLING).sql.toLowerCase(),
    type,
  ]),
);

/** What a column of a type holds; nothing for a type the module gives no column. */
export function StoredType(columnType: string): SqlType | undefined {
  return BOUNDED_TEXT.test(columnType) ? TEXT : STORED.get(columnType);
}
