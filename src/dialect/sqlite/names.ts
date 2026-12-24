import type { NamingSyntax } from "../names";

const SEPARATOR = "__";
const CROSS_INSTANCE_INDEX_SUFFIX = "__g";

/** SQLite compares every name without case, ASCII letters alone folded. */
function Fold(name: string): string {
  return name.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

/** The names of one database share one list, tables and indexes alike, so an index's starts with its table's. */
export const NAMES: NamingSyntax = {
  fit: (name) => name,
  fold: Fold,
  table: (prefix, schemaId, tableId) => ({
    table: `${prefix}${schemaId}${SEPARATOR}${tableId}`,
  }),
  instances: { table: "__antelope_instances" },
  index: ({ table }, _tableId, indexId) => `${table}${SEPARATOR}${indexId}`,
  twin: ({ table }, _tableId, indexId) =>
    `${table}${SEPARATOR}${indexId}${CROSS_INSTANCE_INDEX_SUFFIX}`,
};
