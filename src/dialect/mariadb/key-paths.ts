import { type Sql, lit, sql } from "../../statement";

/** The first character of a key that no quoted step of a MariaDB path starts with: `$."-a"` is a syntax error. */
export const DASH = "-";

/** What an unquoted step ends at or cannot hold, the control characters aside. */
const STEP_SPECIAL = String.raw`"*.\[\\`;
/** A key that starts with {@link DASH} and that an unquoted step spells whole, as `$.-a b` does. */
const BARE_KEY = new RegExp(
  String.raw`^-[^\u0000-\u001f${STEP_SPECIAL}]*$`,
  "u",
);
/** {@link BARE_KEY} as the server matches it, whose `$` also matches before a final line feed. */
const BARE_KEY_PATTERN = String.raw`\A-[^\x00-\x1f${STEP_SPECIAL}]*\z`;

/** {@link DASH} as JSON text escapes it. */
const ESCAPED_DASH = String.raw`\u002d`;

/**
 * Whether a path spells the key as a document does. Any other key starts with {@link DASH} and holds
 * what only a quoted step can. Its step escapes the dash: the functions that decode a path's keys
 * find it, `JSON_SET`, `JSON_REMOVE`, `JSON_EXISTS`, `JSON_QUERY` and `JSON_VALUE`, while
 * `JSON_EXTRACT` and `JSON_CONTAINS_PATH` do not.
 */
export function IsSpellable(key: string): boolean {
  return !key.startsWith(DASH) || BARE_KEY.test(key);
}

function KeyStep(key: string): string {
  if (BARE_KEY.test(key)) {
    return `.${key}`;
  }
  const quoted = JSON.stringify(key);
  return key.startsWith(DASH)
    ? `."${ESCAPED_DASH}${quoted.slice(`"${DASH}`.length)}`
    : `.${quoted}`;
}

/**
 * A path through keys. A quoted step is JSON text, so a control character is an escape there: a raw
 * one makes `JSON_EXISTS` and `JSON_QUERY` answer NULL.
 */
export function KeyPath(keys: readonly string[]): Sql {
  return lit(`$${keys.map(KeyStep).join("")}`);
}

/** Up to 0.3.0 a key column over a key that starts with {@link DASH} read a path that is a syntax error. */
export function RereadKeys(path: readonly string[]): string {
  return path.some((key) => key.startsWith(DASH)) ? ":dash" : "";
}

/** {@link KeyPath} of the one key a statement computes. */
export function ComputedPath(key: Sql): Sql {
  const quoted = sql`CAST(JSON_QUOTE(${key}) AS CHAR)`;
  const escaped = sql`REGEXP_REPLACE(${quoted}, ${lit(`^"${DASH}`)}, ${lit(`"\\${ESCAPED_DASH}`)})`;
  return sql`CONCAT('$.', IF(${key} REGEXP ${lit(BARE_KEY_PATTERN)}, ${key}, ${escaped}))`;
}
