import { type CustomTypesConfig, types } from "pg";

const BOOLEAN = 16;
const BYTES = 17;
const INSTANT = 1184;

const YEAR_CHARS = 4;
const UTC_OFFSET = "+00";

const INFINITE: ReadonlyMap<string, number> = new Map([
  ["infinity", Infinity],
  ["-infinity", -Infinity],
]);

/**
 * An instant as the decoder reads one, in the UTC every session is pinned to: one of a year outside
 * 1 to 9999 as a document spells it, and an infinite one as a number.
 */
function InstantCell(text: string): string | number {
  if (text[YEAR_CHARS] === "-" && text.endsWith(UTC_OFFSET)) {
    return text.slice(0, -UTC_OFFSET.length);
  }
  return (
    INFINITE.get(text) ??
    text.replace(" ", "T").replace(UTC_OFFSET, `${UTC_OFFSET}:00`)
  );
}

/** Bytes, whichever of its two spellings the server's `bytea_output` picks. */
function BytesCell(text: string): string | Buffer {
  const parsed: unknown = types.getTypeParser(BYTES)(text);
  return Buffer.isBuffer(parsed) ? parsed : text;
}

function TextCell(text: string): string {
  return text;
}

type CellParser = (text: string) => string | number | Buffer;

const PARSERS: ReadonlyMap<number, CellParser> = new Map<number, CellParser>([
  [BOOLEAN, (text) => (text === "t" ? 1 : 0)],
  [BYTES, BytesCell],
  [INSTANT, InstantCell],
]);

/** Cells as every engine hands them to the decoder: JSON, numbers and instants as text, booleans as 1 or 0. */
export const CELLS: CustomTypesConfig = {
  getTypeParser: (type: number) => PARSERS.get(type) ?? TextCell,
};
