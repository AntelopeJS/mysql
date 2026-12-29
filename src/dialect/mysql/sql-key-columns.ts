import type { JsonKind, KeyColumnSyntax, ScalarKind } from "../sql-types";
import type { KeyColumn } from "../../implementations/database/paths";
import { type Sql, lit, sql } from "../../statement";
import type { Flavour } from "./flavour";
import { KeyColumnName } from "./names";
import { Is, Unquoted } from "./sql-json-kinds";

/** InnoDB's key length limit with the DYNAMIC row format, in bytes. */
const KEY_BUDGET_BYTES = 3072;

/** The most bytes a character takes in `utf8mb4`. */
const BYTES_PER_CHAR = 4;

/** MySQL's own order of JSON kinds, lowest first, as `ORDER BY` sorts a JSON column. */
const RANKS: Readonly<Record<JsonKind, number>> = {
  null: 0,
  number: 1,
  string: 2,
  object: 3,
  array: 4,
  boolean: 5,
};

/** The rank of the kinds a JSON column can hold that no JSON text spells, such as a `DATE`; MySQL sorts them last. */
const OTHER_RANK = 6;

/** A rank's tag is its one digit, so the tags of the ranks sort in the ranks' order. */
function Tagged(rank: number, text?: Sql): Sql {
  const tag = lit(String(rank));
  return text === undefined ? tag : sql`CONCAT(${tag}, ${text})`;
}

/**
 * The tag of the value's kind, followed by a string's text or an object's, an array's or another
 * value's canonical text; NULL for a null and an absent value.
 */
function RankedText(value: Sql): Sql {
  return sql`(CASE WHEN ${Is(value, ["string"])} THEN ${Tagged(RANKS.string, Unquoted(value))} WHEN ${Is(value, ["number"])} THEN ${Tagged(RANKS.number)} WHEN ${Is(value, ["boolean"])} THEN ${Tagged(RANKS.boolean)} WHEN ${Is(value, ["object"])} THEN ${Tagged(RANKS.object, sql`CAST(${value} AS CHAR)`)} WHEN ${Is(value, ["array"])} THEN ${Tagged(RANKS.array, sql`CAST(${value} AS CHAR)`)} WHEN ${Is(value, ["null"])} THEN NULL ELSE ${Tagged(OTHER_RANK, sql`CAST(${value} AS CHAR)`)} END)`;
}

/** A number, 0 or 1 for a boolean, 0 for any other value, and NULL for an absent one. */
export function RankedNumber(value: Sql, jsonTrue: Sql): Sql {
  return sql`(CASE WHEN ${value} IS NULL THEN NULL WHEN ${Is(value, ["number"])} THEN CAST(${value} AS DOUBLE) WHEN ${Is(value, ["boolean"])} THEN (${value} = ${jsonTrue}) ELSE 0 END)`;
}

/** The tag of a value's kind, then a string's text or a container's: what orders values of two kinds. */
export function KindTagged(value: Sql): Sql {
  return sql`COALESCE(${RankedText(value)}, ${Tagged(RANKS.null)})`;
}

/**
 * How a key column's source value reads as what the column holds: a declared string column's own
 * text, a JSON string, number or boolean by kind, and the two columns of a value key.
 */
export function KeyColumnsOf(
  flavour: Flavour,
  reads: Record<ScalarKind, (value: Sql) => Sql>,
): KeyColumnSyntax {
  const jsonTrue = flavour.json(lit("true"));
  const held: Record<KeyColumn["read"], (value: Sql) => Sql> = {
    text: (value) => value,
    string: reads.text,
    double: reads.float,
    bool: reads.bool,
    "ranked-text": RankedText,
    "ranked-number": (value) => RankedNumber(value, jsonTrue),
  };
  return {
    name: KeyColumnName,
    reread: flavour.rereadKeys,
    budgetBytes: KEY_BUDGET_BYTES,
    bytesPerChar: BYTES_PER_CHAR,
    held: (read, value) => held[read](value),
    ranks: RANKS,
    tagged: Tagged,
  };
}
