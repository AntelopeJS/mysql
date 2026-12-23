import { createHash } from "node:crypto";

import type { NamingSyntax } from "../names";
import {
  MAX_INSTANCE_ID_CHARS,
  MAX_KEY_CHARS,
} from "../../implementations/database/utils";
import { MAX_IDENTIFIER_CHARS } from "./spelling";

const DIGEST_CHARS = 8;
const DIGEST_SEPARATOR = "_";
const KEPT_CHARS =
  MAX_IDENTIFIER_CHARS - DIGEST_CHARS - DIGEST_SEPARATOR.length;
const TABLE_SEPARATOR = "__";
const CROSS_INSTANCE_INDEX_SUFFIX = "__g";
const KEY_COLUMN_PREFIX = "__k_";
const KEY_COLUMN_READABLE_CHARS =
  MAX_IDENTIFIER_CHARS -
  KEY_COLUMN_PREFIX.length -
  DIGEST_SEPARATOR.length -
  DIGEST_CHARS;
const PRIMARY_KEY_NAME = "primary";
const UNREADABLE = /[^\p{L}\p{N}_]/gu;

function Digest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, DIGEST_CHARS);
}

/** Keeps the first 55 characters of a name past the limit. MySQL counts characters, not bytes. */
function Fit(name: string): string {
  const characters = Array.from(name);
  if (characters.length <= MAX_IDENTIFIER_CHARS) {
    return name;
  }
  return `${characters.slice(0, KEPT_CHARS).join("")}${DIGEST_SEPARATOR}${Digest(name)}`;
}

/** Column and index names compare without case, and a server may compare table names so too. */
function Fold(name: string): string {
  return name.toLowerCase();
}

/**
 * Index names are per table in MySQL, so the index id is the name; an id that reads as `PRIMARY`,
 * which only the primary key may use, is suffixed.
 */
function IndexName(_tableId: string, indexId: string): string {
  const name = Fit(indexId);
  return Fold(name) === PRIMARY_KEY_NAME
    ? `${name}${DIGEST_SEPARATOR}${Digest(indexId)}`
    : name;
}

/**
 * The readable words of what a key column reads and a digest of its whole definition, so two
 * definitions never share a name and one always gets the same one.
 */
export function KeyColumnName(
  words: readonly string[],
  definition: string,
): string {
  const readable = Array.from(words.join("_").replace(UNREADABLE, "_"))
    .slice(0, KEY_COLUMN_READABLE_CHARS)
    .join("");
  return `${KEY_COLUMN_PREFIX}${readable}${DIGEST_SEPARATOR}${Digest(definition)}`;
}

/**
 * The family's names. Every schema shares the connected database, so the schema id is part of a
 * table's name, after the configured prefix.
 */
export const NAMES: NamingSyntax = {
  fit: Fit,
  fold: Fold,
  limits: { id: MAX_KEY_CHARS, instance: MAX_INSTANCE_ID_CHARS },
  table: (prefix, schemaId, tableId) => ({
    table: Fit(`${prefix}${schemaId}${TABLE_SEPARATOR}${tableId}`),
  }),
  instances: { table: "__antelope_instances" },
  index: (_table, tableId, indexId) => IndexName(tableId, indexId),
  twin: (_table, _tableId, indexId) =>
    Fit(`${indexId}${CROSS_INSTANCE_INDEX_SUFFIX}`),
};
