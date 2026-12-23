import type { IndexSyntax } from "../index-types";
import {
  KeyColumnsOf,
  type KeyPart,
} from "../../implementations/database/paths";
import { IsArray } from "../../implementations/database/types";
import type { Flavour } from "./flavour";

/** InnoDB's limit on the columns of one index, `MAX_REF_PARTS`. */
const MAX_KEY_COLUMNS = 16;

/** What a statement of the family fails with for a key part no plan of its own holds. */
export function UnplannedExpression(field: string): Error {
  return new Error(
    `The family keys '${field}' on a generated column, never on an expression`,
  );
}

function Signed(part: KeyPart): string {
  switch (part.kind) {
    case "instance":
    case "stored":
      return part.column;
    case "key":
    case "value":
      return KeyColumnsOf(part)
        .map((key) => key.name)
        .join(",");
    case "elements":
      return `${part.column}[text]`;
    case "expression":
      throw UnplannedExpression(part.field);
  }
}

/**
 * The family's indexes. Only an array of strings is keyed by its elements: MySQL has no `DOUBLE`
 * cast for multi-valued elements and refuses a write whose array holds an object, so the elements
 * are indexed as `CHAR(512) ARRAY`, which also refuses a write with a longer element.
 */
export function IndexesOf(flavour: Flavour): IndexSyntax {
  return {
    maxColumns: MAX_KEY_COLUMNS,
    guardsWrites: true,
    elements: {
      supported: flavour.multiValuedIndex,
      method: "mv",
      keys: (type) => IsArray(type) && type.elem.kind === "text",
      scoped: true,
    },
    signed: Signed,
  };
}
