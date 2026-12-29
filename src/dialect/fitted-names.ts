import { createHash } from "node:crypto";

import type { NamingSyntax } from "./names";

const DIGEST_CHARS = 8;
const DIGEST_SEPARATOR = "_";
const TABLE_SEPARATOR = "__";
const CROSS_INSTANCE_INDEX_SUFFIX = "__g";
/** What the name of every key column, a generated column of the module, starts with. */
export const KEY_COLUMN_PREFIX = "__k_";
/** What a readable name leaves out, letters past U+FFFF included, which MySQL takes in no name. */
const UNREADABLE = /[^\p{L}\p{N}_]|[\u{10000}-\u{10FFFF}]/gu;

function Digest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, DIGEST_CHARS);
}

/** A name with a digest of `whole`, which two names that would else be one do not share. */
export function Digested(name: string, whole: string): string {
  return `${name}${DIGEST_SEPARATOR}${Digest(whole)}`;
}

/** Column and index names compare without case, and a server may compare table names so too. */
function Fold(name: string): string {
  return name.toLowerCase();
}

/** The names of an engine that names indexes per table, and bounds a name by its characters. */
interface FittedNames {
  readonly names: Omit<NamingSyntax, "limits">;
  /**
   * The readable words of what a key column reads and a digest of its whole definition, so two
   * definitions never share a name and one always gets the same one.
   */
  readonly keyColumn: (words: readonly string[], definition: string) => string;
}

/**
 * Names of at most `maxChars` characters. A longer one keeps its first characters and ends in a
 * digest of the whole, and so does one that holds a character of `refused`, with a `_` in its place.
 *
 * Every schema shares the connected database, so the schema id is part of a table's name, after the
 * configured prefix.
 */
export function FittedNamesOf(maxChars: number, refused?: RegExp): FittedNames {
  const kept = maxChars - DIGEST_CHARS - DIGEST_SEPARATOR.length;
  const readable = kept - KEY_COLUMN_PREFIX.length;
  const fit = (whole: string) => {
    const taken = refused ? whole.replace(refused, "_") : whole;
    const name = taken === whole ? whole : Digested(taken, whole);
    const characters = Array.from(name);
    return characters.length <= maxChars
      ? name
      : Digested(characters.slice(0, kept).join(""), name);
  };
  return {
    names: {
      fit,
      fold: Fold,
      table: (prefix, schemaId, tableId) => ({
        table: fit(`${prefix}${schemaId}${TABLE_SEPARATOR}${tableId}`),
      }),
      instances: { table: "__antelope_instances" },
      index: (_table, _tableId, indexId) => fit(indexId),
      twin: (_table, _tableId, indexId) =>
        fit(`${indexId}${CROSS_INSTANCE_INDEX_SUFFIX}`),
    },
    keyColumn: (words, definition) => {
      const characters = Array.from(words.join("_").replace(UNREADABLE, "_"));
      const name = characters.slice(0, readable).join("");
      return Digested(`${KEY_COLUMN_PREFIX}${name}`, definition);
    },
  };
}
