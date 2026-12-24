import { createHash } from "node:crypto";

import type { NamingSyntax } from "../names";
import { MAX_IDENTIFIER_BYTES } from "./spelling";

const DIGEST_CHARS = 7;
const SEPARATOR = "_";
const CROSS_INSTANCE_INDEX_SUFFIX = "__g";
const REPLACEMENT_INDEX_SUFFIX = "__next";
const KEPT_BYTES = MAX_IDENTIFIER_BYTES - DIGEST_CHARS - SEPARATOR.length;
const CONTINUATION_MASK = 0xc0;
const CONTINUATION_BITS = 0x80;

/** The schema everything the module keeps for itself lives in. */
export const REGISTRY_NAMESPACE = "__antelope";

/** The first `limit` bytes of a text, or fewer where a character would be cut in two. */
function TruncateBytes(text: Buffer, limit: number): string {
  let end = limit;
  while (end > 0 && (text[end] & CONTINUATION_MASK) === CONTINUATION_BITS) {
    end -= 1;
  }
  return text.subarray(0, end).toString("utf8");
}

/** Keeps the first 55 bytes of a name past the limit. PostgreSQL counts bytes, not characters. */
function Fit(name: string): string {
  const bytes = Buffer.from(name, "utf8");
  if (bytes.length <= MAX_IDENTIFIER_BYTES) {
    return name;
  }
  const digest = createHash("sha256")
    .update(name)
    .digest("hex")
    .slice(0, DIGEST_CHARS);
  return `${TruncateBytes(bytes, KEPT_BYTES)}${SEPARATOR}${digest}`;
}

/** An index is named among the tables of its schema, so its name starts with its table's. */
function IndexName(tableId: string, indexId: string): string {
  return Fit(`${tableId}${SEPARATOR}${indexId}`);
}

/** PostgreSQL's names. Every schema id has a PostgreSQL schema of its own, after the configured prefix. */
export const NAMES: NamingSyntax = {
  fit: Fit,
  fold: (name) => name,
  table: (prefix, schemaId, tableId) => ({
    namespace: Fit(`${prefix}${schemaId}`),
    table: Fit(tableId),
  }),
  instances: { namespace: REGISTRY_NAMESPACE, table: "instances" },
  index: (_table, tableId, indexId) => IndexName(tableId, indexId),
  twin: (_table, tableId, indexId) =>
    Fit(`${IndexName(tableId, indexId)}${CROSS_INSTANCE_INDEX_SUFFIX}`),
  replacement: (index) => Fit(`${index}${REPLACEMENT_INDEX_SUFFIX}`),
};
