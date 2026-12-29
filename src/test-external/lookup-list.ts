import type { ValueProxy } from "@antelopejs/interface-database";

import { type SalesRow, Table } from "./sales";

/** A column an index of the client's database leads with, as the other key of a lookup. */
export interface OtherKey {
  readonly table: string;
  readonly key: string;
  readonly index: string;
  /** Values the list holds that are the key of no row, though the column's type may take them. */
  readonly strangers: readonly (string | number | null)[];
}

/** The rows whose keys a list holds, by their place in the table's own order. */
export const LISTED = [40, 5, 12];

/** Every row of `flags` with a list of the values and of a column of its own, so the list is the row's. */
export function Lists(values: readonly SalesRow[string][]) {
  return Table("flags").map((flag: ValueProxy<SalesRow>) => ({
    found: [...values, flag.key("ref")],
  }));
}
