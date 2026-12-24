import type { Spelling } from "../../statement";

const DOUBLE_QUOTE = '"';
const QUOTE = "'";

/**
 * Double-quoted names of any length, and a bare placeholder per value: a numbered one has a name to
 * SQLite, which its client libraries then bind by that name rather than by its place.
 */
export const SPELLING: Spelling = {
  identifier: (name) =>
    `${DOUBLE_QUOTE}${name.replaceAll(DOUBLE_QUOTE, DOUBLE_QUOTE + DOUBLE_QUOTE)}${DOUBLE_QUOTE}`,
  literal: (text) => `${QUOTE}${text.replaceAll(QUOTE, QUOTE + QUOTE)}${QUOTE}`,
  placeholder: () => "?",
  namesArguments: false,
};
