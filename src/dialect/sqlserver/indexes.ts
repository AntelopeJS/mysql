import type { IndexSyntax } from "../index-types";
import {
  KeyColumnsOf,
  type KeyPart,
} from "../../implementations/database/paths";
import { IsArray, IsJsonBacked } from "../../implementations/database/types";

/** SQL Server keys an index on 32 columns, one of which a unique one keeps for the rows with no value. */
const MAX_KEY_COLUMNS = 31;

/** The columns a part of an index's key takes, in key order. */
export function PartColumns(part: KeyPart): readonly string[] {
  switch (part.kind) {
    case "instance":
    case "stored":
      return [part.column];
    case "key":
    case "value":
      return KeyColumnsOf(part).map((key) => key.name);
    case "elements":
      throw new Error(
        `SQL Server has no index over the elements of '${part.field}'`,
      );
    case "expression":
      throw new Error(
        `SQL Server keys '${part.field}' on a computed column, never on an expression`,
      );
  }
}

export const INDEXES: IndexSyntax = {
  maxColumns: MAX_KEY_COLUMNS,
  guardsWrites: true,
  elements: {
    supported: false,
    method: "none",
    keys: (type) => IsArray(type) || IsJsonBacked(type),
    scoped: true,
  },
  signed: (part) => PartColumns(part).join(","),
};
