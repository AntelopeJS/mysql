import type { Row } from "../driver";
import { IsString } from "../implementations/database/guards";
import type { CatalogIndex, ReferenceRow } from "./external";

/** A catalog cell as text, or null where it is absent: MySQL answers some columns as binary strings. */
export function OptionalText(row: Row, column: string): string | null {
  const cell = row.get(column);
  if (cell === null || cell === undefined) {
    return null;
  }
  return Buffer.isBuffer(cell) ? cell.toString("utf8") : String(cell);
}

export function Text(row: Row, column: string): string {
  return OptionalText(row, column) ?? "";
}

export function Flag(row: Row, column: string): boolean {
  return Number(row.get(column)) === 1;
}

export function List(row: Row, column: string): string[] {
  const names: unknown = JSON.parse(OptionalText(row, column) ?? "[]");
  return Array.isArray(names) ? names.filter(IsString) : [];
}

/** An index of another method than a tree has no leading columns, and a partial one holds some rows only. */
export function ParseIndexes(rows: readonly Row[]): CatalogIndex[] {
  return rows.map((row) => ({
    name: Text(row, "name"),
    primary: Flag(row, "is_primary"),
    unique: Flag(row, "is_unique"),
    total: Flag(row, "total"),
    serves: Flag(row, "is_tree") && Flag(row, "total"),
    notNull: Flag(row, "not_null"),
    columns: List(row, "column_names"),
  }));
}

export function ParseReferences(rows: readonly Row[]): ReferenceRow[] {
  return rows.map((row) => ({
    name: Text(row, "name"),
    fromRelation: Text(row, "from_relation"),
    fromColumns: List(row, "from_columns"),
    toRelation: Text(row, "to_relation"),
    toColumns: List(row, "to_columns"),
  }));
}
