import { IsOneTerm, type Sql, join, sql } from "../../statement";

/**
 * The collation every text of the module compares in: by its UTF-16 units, whatever the database's
 * own. Stated on each text read out of JSON, which `OPENJSON` answers in a collation of its own.
 */
export const BINARY = sql`COLLATE Latin1_General_100_BIN2`;

/** A collation that counts a character outside the first 65,536 as one. */
const BY_CODE_POINT = sql`COLLATE Latin1_General_100_CI_AS_SC`;

/**
 * A text in a collation, whichever it has. The server reads neither two collations in a row nor a
 * parenthesis that holds a subselect and its collation alone, so a text that is no single term is
 * made one that is neither.
 */
export function InCollation(text: Sql, collation: Sql): Sql {
  return IsOneTerm(text)
    ? sql`(${text} ${collation})`
    : sql`((N'' + (${text})) ${collation})`;
}

/** The most arguments `CONCAT` takes. */
const PARTS_A_CALL = 254;

/** Text of any length, in the module's collation. */
export function WholeText(value: Sql): Sql {
  return sql`CAST(${value} AS nvarchar(max)) ${BINARY}`;
}

/**
 * Texts one after the other, an SQL NULL read as nothing. The first is made a text of any length,
 * since a concatenation of sized texts is cut at 4,000 characters.
 */
export function Concatenated(parts: readonly Sql[]): Sql {
  const [first, ...rest] = parts;
  if (rest.length === 0) {
    return sql`COALESCE(${WholeText(first)}, N'')`;
  }
  if (parts.length <= PARTS_A_CALL) {
    return sql`CONCAT(${join([WholeText(first), ...rest], sql`, `)})`;
  }
  const groups: Sql[] = [];
  for (let from = 0; from < parts.length; from += PARTS_A_CALL) {
    groups.push(Concatenated(parts.slice(from, from + PARTS_A_CALL)));
  }
  return Concatenated(groups);
}

/** The bytes of a text, the spaces it ends with counted, which `=` and `LEN` leave out. */
export function TextSize(text: Sql): Sql {
  return sql`DATALENGTH(${text})`;
}

/** The characters of a text. `LEN` counts no space at the end, so a character is put after it. */
export function Characters(text: Sql): Sql {
  return sql`(LEN((CAST(${text} AS nvarchar(max)) + N'.') ${BY_CODE_POINT}) - 1)`;
}

/** Between the pieces of a comparison an equality ends each text by, since SQL Server ignores the spaces a text ends with. */
export const TEXT_END = sql`NCHAR(0)`;
