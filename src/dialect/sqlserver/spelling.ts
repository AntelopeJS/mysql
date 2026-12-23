import type { Spelling } from "../../statement";

const CLOSING = "]";
const QUOTE = "'";
/** The most characters SQL Server holds of a name. */
export const MAX_NAME_CHARS = 128;

/** A backslash before a line break inside a literal continues the line, and both characters are lost. */
const CONTINUATION = /\\(?=\r?\n)/g;

function Quoted(text: string): string {
  return `N${QUOTE}${text.replaceAll(QUOTE, QUOTE + QUOTE)}${QUOTE}`;
}

function Literal(text: string): string {
  const pieces = text.replace(CONTINUATION, "\\\0").split("\0");
  return pieces.length === 1
    ? Quoted(text)
    : `(${pieces.map(Quoted).join(" + ")})`;
}

/** Bracketed names, Unicode literals and named arguments, so a repeated value is one argument. */
export const SPELLING: Spelling = {
  identifier: (name) => {
    if (name.length > MAX_NAME_CHARS) {
      throw new Error(
        `SQL Server holds names of ${MAX_NAME_CHARS} characters, and '${name}' has ${name.length}`,
      );
    }
    return `[${name.replaceAll(CLOSING, CLOSING + CLOSING)}]`;
  },
  literal: Literal,
  placeholder: (position) => `@p${position}`,
  namesArguments: true,
};
