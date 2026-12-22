import type { IndexSyntax } from "../index-types";
import type { KeyPart } from "../../implementations/database/paths";
import { IsJsonBacked } from "../../implementations/database/types";
import { Bind, type Sql, ident } from "../../statement";
import { SPELLING } from "./spelling";

/** `INDEX_MAX_KEYS`, the most columns the server lets one index key on. */
const MAX_KEY_COLUMNS = 32;

/** A part of an index's key: a stored column, or the expression a read of the field compiles to. */
export function KeyOf(part: KeyPart): Sql {
  switch (part.kind) {
    case "instance":
    case "stored":
    case "elements":
      return ident(part.column);
    case "expression":
      return part.sql;
    case "key":
    case "value":
      throw new Error(
        `PostgreSQL keys '${part.field}' on an expression, never on a generated column`,
      );
  }
}

/** The part as the statement that builds the index spells it, which binds no value. */
function Signed(part: KeyPart): string {
  return Bind(KeyOf(part), SPELLING).sql;
}

/** A GIN index holds the elements of any JSON value, so it keys every list and document whole. */
export const INDEXES: IndexSyntax = {
  maxColumns: MAX_KEY_COLUMNS,
  guardsWrites: false,
  elements: {
    supported: true,
    method: "gin",
    keys: IsJsonBacked,
    scoped: false,
  },
  signed: Signed,
};
