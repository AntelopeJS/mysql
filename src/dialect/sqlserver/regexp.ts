import type { RegexSyntax } from "../sql-types";
import { sql } from "../../statement";

/** The white space of JavaScript, of which the server's `\s` holds the part in ASCII. */
const SPACES =
  "\\t-\\r \\x{a0}\\x{1680}\\x{2000}-\\x{200a}\\x{2028}\\x{2029}\\x{202f}\\x{205f}\\x{3000}\\x{feff}";

const ANY = "\\x{0}-\\x{10ffff}";

/** What JavaScript and the server read apart, outside a class: `.`, a class of nothing, and a named group. */
const TOKENS = /\\u([0-9a-fA-F]{4})|\\([^])|\[\^?\]|\[\^?|\]|\.|\(\?<(?![=!])/g;

const OUTSIDE: ReadonlyMap<string, string> = new Map([
  [".", "[^\\n\\r\\x{2028}\\x{2029}]"],
  ["[]", `[^${ANY}]`],
  ["[^]", `[${ANY}]`],
  ["(?<", "(?P<"],
]);

function Escaped(char: string, isInClass: boolean): string {
  switch (char) {
    case "/":
      return char;
    case "s":
      return isInClass ? SPACES : `[${SPACES}]`;
    case "S":
      return isInClass ? "\\S" : `[^${SPACES}]`;
    default:
      return `\\${char}`;
  }
}

/** A JavaScript pattern as RE2 reads it, whose library the server runs. */
function TranslatePattern(pattern: string): string {
  let isInClass = false;
  return pattern.replace(
    TOKENS,
    (token: string, unit?: string, escaped?: string) => {
      if (unit !== undefined) {
        return `\\x{${unit}}`;
      }
      if (escaped !== undefined) {
        return Escaped(escaped, isInClass);
      }
      const spelled = isInClass ? undefined : OUTSIDE.get(token);
      if (spelled !== undefined) {
        return spelled;
      }
      if (isInClass && token.endsWith("]")) {
        isInClass = false;
        return token.replace("[", "\\[");
      }
      if (isInClass || !token.startsWith("[")) {
        return token.replace("[", "\\[");
      }
      isInClass = true;
      return token;
    },
  );
}

/** Regular expressions, which SQL Server 2025 has in a database of compatibility level 170. */
export const REGEXP: RegexSyntax = {
  matchesRendering: true,
  translate: TranslatePattern,
  matches: (text, pattern) => sql`REGEXP_LIKE(${text}, ${pattern})`,
};
