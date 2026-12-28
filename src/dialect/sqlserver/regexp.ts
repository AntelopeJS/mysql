import { type CharSet, Complement, SPACES } from "./char-set";
import type { RegexSyntax } from "../sql-types";
import { sql } from "../../statement";

const HEX = 16;

function Spelled(set: CharSet): string {
  return set
    .map(
      ([low, high]) => `\\x{${low.toString(HEX)}}-\\x{${high.toString(HEX)}}`,
    )
    .join("");
}

/** The characters past the first 65,536, which JavaScript reads as two. */
const ASTRAL = "\\x{10000}-\\x{10ffff}";

/** The white space of JavaScript, of which the server's `\s` holds the part in ASCII, and all else. */
const SPACE = Spelled(SPACES);
const NOT_SPACE = `${Spelled(Complement(SPACES))}${ASTRAL}`;

const ANY = "\\x{0}-\\x{10ffff}";

/** What JavaScript and the server read apart: an escape, a class, `.`, and a named group. Two escapes that make a surrogate pair are one character. */
const TOKENS =
  /\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}|\\[^]|\[(\^?)((?:\\[^]|[^\]\\])*)\]|\.|\(\?<(?![=!])/g;

/** A character, an escape or a hyphen between the brackets of a class. */
const MEMBER =
  /\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}|\\[^]|[^]/g;

/** An escape that stands for many characters, which no range starts or ends with. */
const MANY = /^\\[dDwWsS]$/;

/** The one character `\uHHHH` escapes name, by its code point. */
function Unit(escapes: string): string {
  const units = (escapes.match(/[0-9a-fA-F]{4}/g) ?? []).map((digits) =>
    Number.parseInt(digits, HEX),
  );
  const code = String.fromCharCode(...units).codePointAt(0) ?? 0;
  return `\\x{${code.toString(HEX)}}`;
}

/** A member of a class as the server reads it, whose brackets and hyphens stand for themselves. */
function Member(text: string): string {
  switch (text) {
    case "\\s":
      return SPACE;
    case "\\S":
      return NOT_SPACE;
    case "\\b":
      return "\\x{8}";
    case "\\/":
      return "/";
    case "-":
    case "[":
      return `\\${text}`;
    default:
      return text.startsWith("\\u") ? Unit(text) : text;
  }
}

/** A hyphen beside an escape that stands for many characters is a hyphen, and any other between two members a range. */
function Class(isNegated: boolean, body: string): string {
  const members = body.match(MEMBER) ?? [];
  const read: string[] = [];
  for (let at = 0; at < members.length; at += 1) {
    const [low, hyphen, high] = members.slice(at, at + 3);
    read.push(Member(low));
    if (hyphen === "-" && high !== undefined) {
      const isRange = !MANY.test(low) && !MANY.test(high);
      read.push(isRange ? "-" : Member("-"), Member(high));
      at += 2;
    }
  }
  if (read.length === 0) {
    return isNegated ? `[${ANY}]` : `[^${ANY}]`;
  }
  return `[${isNegated ? "^" : ""}${read.join("")}]`;
}

/** A JavaScript pattern as RE2 reads it, whose library the server runs. */
function TranslatePattern(pattern: string): string {
  return pattern.replace(
    TOKENS,
    (token: string, negation?: string, body?: string) => {
      if (body !== undefined) {
        return Class(negation === "^", body);
      }
      switch (token) {
        case ".":
          return "[^\\n\\r\\x{2028}\\x{2029}]";
        case "(?<":
          return "(?P<";
        case "\\s":
          return `[${SPACE}]`;
        case "\\S":
          return `[^${SPACE}]`;
        case "\\/":
          return "/";
        default:
          return token.startsWith("\\u") ? Unit(token) : token;
      }
    },
  );
}

/** Regular expressions, which SQL Server 2025 has in a database of compatibility level 170. It takes no pattern of any length. */
export const REGEXP: RegexSyntax = {
  matchesRendering: true,
  translate: TranslatePattern,
  matches: (text, pattern) =>
    sql`REGEXP_LIKE(${text}, CAST(${pattern} AS nvarchar(4000)))`,
};
