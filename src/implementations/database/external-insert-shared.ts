import type { Dialect } from "../../dialect";
import type { InsertParts } from "../../dialect/write-types";
import { type Sql, join, sql } from "../../statement";
import type { ExternalRelation } from "./fields";
import type { ColumnDescriptor } from "./external-types";
import { IdOfWrittenRow, Table, WriteColumn } from "./external-write-shared";
import { ID_COLUMN } from "./utils";

const AND = sql` AND `;

/** The value the server gave the key column the last `INSERT` on the session left out, in its first row. */
export const GENERATED_KEY = sql`LAST_INSERT_ID()`;

export interface InsertedColumn {
  column: string;
  value: Sql;
}

function UnreportedKey(
  external: ExternalRelation,
  part: ColumnDescriptor,
): Error {
  return new Error(
    `Key column ${part.label} of ${external.label} has no value in the payload: give it one, since only an AUTO_INCREMENT key is answered back after an insert`,
  );
}

/**
 * Each key column as the inserted row holds it: the value the payload wrote, or the key the server
 * generated. A key column neither gives is refused, since nothing reads it back.
 */
export function KeyValues(
  external: ExternalRelation,
  key: readonly ColumnDescriptor[],
  columns: readonly InsertedColumn[],
): Map<string, Sql> {
  const written = new Map(
    columns.map((column) => [column.column, column.value]),
  );
  return new Map(
    key.map((part) => {
      const value = written.get(part.column);
      if (value) {
        return [part.column, value];
      }
      if (part.identity === null) {
        throw UnreportedKey(external, part);
      }
      return [part.column, GENERATED_KEY];
    }),
  );
}

/** A key column's value of {@link KeyValues} as the column holds it. */
export function HeldValue(
  part: ColumnDescriptor,
  values: ReadonlyMap<string, Sql>,
): Sql {
  const value = values.get(part.column) ?? GENERATED_KEY;
  return value === GENERATED_KEY || !part.held ? value : part.held(value);
}

/** The key of a row by the values it was written with, each as its column holds it. */
export function KeyMatch(
  key: readonly ColumnDescriptor[],
  held: (part: ColumnDescriptor) => Sql,
): Sql {
  return join(
    key.map((part) => sql`${WriteColumn(part.column)} = ${held(part)}`),
    AND,
  );
}

/** One `INSERT` of documents that name the same columns in the same order. */
export function InsertOf(
  external: ExternalRelation,
  documents: readonly (readonly InsertedColumn[])[],
): InsertParts {
  return {
    table: Table(external),
    columns: documents[0].map(({ column }) => column),
    rows: documents.map((columns) => columns.map(({ value }) => value)),
  };
}

/** The insert answering the written rows' `_id`s, on an engine whose inserts answer. */
export function Answering(
  insert: InsertParts,
  key: readonly ColumnDescriptor[],
  dialect: Dialect,
): Sql {
  return dialect.sql.writes.insert({
    ...insert,
    answers: {
      value: (column) => IdOfWrittenRow(dialect, key, column),
      as: ID_COLUMN,
    },
  });
}
