import type { Spelling } from "../../statement";

/** The longest identifier PostgreSQL keeps, in bytes; it cuts a longer one without failing. */
export const MAX_IDENTIFIER_BYTES = 63;

/** The most bytes one UTF-16 unit takes in UTF-8. */
const MAX_UTF8_BYTES = 3;

const DOUBLE_QUOTE = '"';
const QUOTE = "'";
const BACKSLASH = "\\";

function Identifier(name: string): string {
  const length =
    name.length * MAX_UTF8_BYTES > MAX_IDENTIFIER_BYTES
      ? Buffer.byteLength(name, "utf8")
      : name.length;
  if (length > MAX_IDENTIFIER_BYTES) {
    throw new Error(
      `Identifier '${name}' is ${length} bytes long; PostgreSQL accepts at most ${MAX_IDENTIFIER_BYTES}`,
    );
  }
  return name.includes(DOUBLE_QUOTE)
    ? `${DOUBLE_QUOTE}${name.replaceAll(DOUBLE_QUOTE, DOUBLE_QUOTE + DOUBLE_QUOTE)}${DOUBLE_QUOTE}`
    : `${DOUBLE_QUOTE}${name}${DOUBLE_QUOTE}`;
}

/** Marked `E` where it holds a backslash, so it reads the same whatever `standard_conforming_strings` is. */
function Literal(text: string): string {
  const quoted = text.replaceAll(QUOTE, QUOTE + QUOTE);
  return quoted.includes(BACKSLASH)
    ? `E${QUOTE}${quoted.replaceAll(BACKSLASH, BACKSLASH + BACKSLASH)}${QUOTE}`
    : `${QUOTE}${quoted}${QUOTE}`;
}

/** Double-quoted names, and one numbered placeholder per value however often the statement repeats it. */
export const SPELLING: Spelling = {
  identifier: Identifier,
  literal: Literal,
  placeholder: (position) => `$${position}`,
  namesArguments: true,
};
