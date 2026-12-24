import { type Sql, lit, sql } from "../../statement";

/**
 * A key some writer of JSON spells with an escape: a character outside printable ASCII, or one that
 * means something in HTML or in JSON. A path matches a key as the document spells it, where
 * `OPENJSON` answers the key it spells.
 */
const ESCAPED_KEY = /[^\x20-\x7e]|["'\\/<>&+`]/;

export function MayBeEscaped(key: string): boolean {
  return ESCAPED_KEY.test(key);
}

const HEX = 16;
const HEX_DIGITS = 4;

/** Escapes each UTF-16 unit of a JSON string that `chars` matches by its code. */
function Escaped(json: string, chars: RegExp, isUpper: boolean): string {
  return json.replace(chars, (unit) => {
    const code = unit.charCodeAt(0).toString(HEX).padStart(HEX_DIGITS, "0");
    return `\\u${isUpper ? code.toUpperCase() : code}`;
  });
}

const NOT_ASCII = /[\u0080-\uffff]/g;
const HTML = /[<>&]/g;
const HTML_AND_NOT_ASCII = /[\u0080-\uffff<>&'+`]/g;

/** How Python, PHP, Go and .NET spell a key by default, given how `JSON.stringify` does. */
const SPELLINGS: readonly ((json: string) => string)[] = [
  (json) => Escaped(json, NOT_ASCII, false),
  (json) => Escaped(json, NOT_ASCII, false).replaceAll("/", "\\/"),
  (json) => Escaped(json, HTML, false),
  (json) => Escaped(json, HTML_AND_NOT_ASCII, true),
];

/**
 * A document with `keys` spelled as a path spells them, for a computed column, which reads by paths
 * alone. A text of the document that is one of the keys is spelled another way too, and stays the
 * same text.
 */
export function Respelled(document: Sql, keys: readonly string[]): Sql {
  return keys.filter(MayBeEscaped).reduce((whole, key) => {
    const plain = JSON.stringify(key);
    const others = new Set(SPELLINGS.map((spell) => spell(plain)));
    others.delete(plain);
    return [...others].reduce(
      (text, other) => sql`REPLACE(${text}, ${lit(other)}, ${lit(plain)})`,
      whole,
    );
  }, document);
}
