import type { IndexSyntax } from "../index-types";
import type { KeyPart } from "../../implementations/database/paths";
import { IsArray, IsJsonBacked } from "../../implementations/database/types";
import { Bind, type Sql, ident } from "../../statement";
import { SPELLING } from "./spelling";
import { SortKey, StoredContainer } from "./sql-json";

/** The most columns SQLite lets a table or an index hold. */
const MAX_KEY_COLUMNS = 2000;

/** A part of an index's key: a stored column, or the expression a read of the field compiles to. */
function KeyOf(part: KeyPart): Sql {
  switch (part.kind) {
    case "instance":
    case "stored":
      return ident(part.column);
    case "expression":
      return part.isJson ? SortKey(part.sql) : part.sql;
    case "elements":
      throw new Error(
        `SQLite has no index over the elements of '${part.field}'`,
      );
    case "key":
    case "value":
      throw new Error(
        `SQLite keys '${part.field}' on an expression, never on a generated column`,
      );
  }
}

/**
 * The columns a part takes in an index: {@link KeyOf} alone, but in a unique one the text of a list or
 * an object after the key all of them share.
 */
export function KeysOf(part: KeyPart, isUnique: boolean): readonly Sql[] {
  return isUnique && part.kind === "expression" && part.isJson
    ? [KeyOf(part), StoredContainer(part.sql)]
    : [KeyOf(part)];
}

export const INDEXES: IndexSyntax = {
  maxColumns: MAX_KEY_COLUMNS,
  guardsWrites: false,
  elements: {
    supported: false,
    method: "none",
    keys: (type) => IsArray(type) || IsJsonBacked(type),
    scoped: true,
  },
  signed: (part) => Bind(KeyOf(part), SPELLING).sql,
};
