import type { Dialect } from "../../dialect";
import type { CatalogColumn } from "../../dialect/external";
import { SCALAR_KINDS } from "./external-types";
import { ArrayOf, type SqlType } from "./types";

const FIELD_TOKENS: Record<Exclude<SqlType["kind"], "array">, string> = {
  text: "string",
  float: "number",
  bool: "boolean",
  timestamp: "date",
  json: "object",
};

function FieldToken(kind: SqlType): string {
  return kind.kind === "array"
    ? `${FieldToken(kind.elem)}[]`
    : FIELD_TOKENS[kind.kind];
}

/** A declaration registration accepts for a column, as the `@Field` token and the parsed kind. */
export interface AcceptedDeclaration {
  declared: string;
  kind: SqlType;
  lossy?: string;
}

/** Every kind a column could be declared as, the proposed one first; an array's are arrays too. */
function Candidates(proposed: SqlType): SqlType[] {
  if (proposed.kind === "array") {
    return Candidates(proposed.elem).map(ArrayOf);
  }
  return [
    ...SCALAR_KINDS.filter((kind) => kind.kind === proposed.kind),
    ...SCALAR_KINDS.filter((kind) => kind.kind !== proposed.kind),
  ];
}

/**
 * Every declaration registration accepts for a column, the one a generator should propose first,
 * each with the reason it does not round-trip when it does not. The same policy registration reads
 * decides it, so a declaration listed here is one registration takes.
 */
export function AcceptedDeclarations(
  dialect: Dialect,
  column: CatalogColumn,
): AcceptedDeclaration[] {
  const types = dialect.external.types;
  const proposed = types.proposed(column);
  if (!proposed) {
    return [];
  }
  return Candidates(proposed).flatMap((kind) => {
    const reading = types.reading(kind, column);
    return reading
      ? [{ declared: FieldToken(kind), kind, lossy: reading.lossy }]
      : [];
  });
}

/** Why no declaration reads a column, for a catalog that lists it anyway. */
export function UnsupportedReason(column: CatalogColumn): string {
  return `no field type reads a ${column.native} column`;
}
