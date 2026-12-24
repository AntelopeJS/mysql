import type { Spelling } from "../../statement";

/**
 * The longest identifier MySQL and MariaDB accept, in characters, for tables, columns, indexes and
 * triggers. Every generated name is fitted to it before it is quoted.
 */
export const MAX_IDENTIFIER_CHARS = 64;

const BACKTICK = "`";
const QUOTE = "'";
const BACKSLASH = "\\";

function Identifier(name: string): string {
  const length = Array.from(name).length;
  if (length > MAX_IDENTIFIER_CHARS) {
    throw new Error(
      `Identifier '${name}' is ${length} characters long; MySQL accepts at most ${MAX_IDENTIFIER_CHARS}`,
    );
  }
  return `${BACKTICK}${name.replaceAll(BACKTICK, BACKTICK + BACKTICK)}${BACKTICK}`;
}

/** Escapes backslashes because every session runs without `NO_BACKSLASH_ESCAPES`, which the session pin guarantees. */
function Literal(text: string): string {
  const escaped = text
    .replaceAll(BACKSLASH, BACKSLASH + BACKSLASH)
    .replaceAll(QUOTE, QUOTE + QUOTE);
  return `${QUOTE}${escaped}${QUOTE}`;
}

/** The family's spelling: backticks, backslash escapes, and one `?` with its own argument per value. */
export const SPELLING: Spelling = {
  identifier: Identifier,
  literal: Literal,
  placeholder: () => "?",
  namesArguments: false,
};
