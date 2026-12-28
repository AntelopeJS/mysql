import type { Row } from "../../connection";
import type { RowSyntax } from "../../dialect/sql-row-types";
import type { TableModel } from "./fields";
import type { KeyTypes, SqlType } from "./types";
import {
  DEFAULT_INSTANCE_ID,
  EXTRA_COLUMN,
  ID_COLUMN,
  INSTANCE_COLUMN,
} from "./utils";
import { IsDocument, IsString } from "./guards";

/** A decoded value: JSON's values, and a `Date` revived where the type declares one. */
export type RowValue =
  | string
  | number
  | boolean
  | Date
  | null
  | undefined
  | RowValue[]
  | RowObject;

/** A JSON object keyed by member, or a document keyed by field. */
export interface RowObject {
  [name: string]: RowValue;
}

/** A cell as the driver hands it over: JSON, instants and integers arrive as text. */
type Cell = ReturnType<Row["get"]>;

/** `JSON.parse`, typed by what it answers: the values JSON spells, and nothing else. */
const JSON_TEXT: { parse(text: string): RowValue } = JSON;

/** `DATETIME(6)` as the driver spells it, in the session's UTC. */
const STORED_INSTANT = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d{1,6})?$/;

/** An instant of a year that `new Date` reads with a sign alone, as PostgreSQL spells it in a document. */
const DISTANT_INSTANT =
  /^(\d{4,6})(-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?)\+00:00( BC)?$/;

const YEAR_DIGITS = 6;

function DistantInstant(text: string): Date | undefined {
  const [, digits, rest, before] = DISTANT_INSTANT.exec(text) ?? [];
  if (digits === undefined) {
    return undefined;
  }
  const year = before ? 1 - Number(digits) : Number(digits);
  const signed = String(Math.abs(year)).padStart(YEAR_DIGITS, "0");
  return new Date(`${year < 0 ? "-" : "+"}${signed}${rest}Z`);
}

/** The instant a text spells: a stored instant in UTC, or anything `new Date` reads. */
function InstantOf(text: string): Date {
  const stored = STORED_INSTANT.exec(text);
  if (!stored) {
    const read = new Date(text);
    return Number.isNaN(read.getTime()) ? (DistantInstant(text) ?? read) : read;
  }
  const fraction = (stored[3] ?? ".000").slice(0, 4).padEnd(4, "0");
  return new Date(`${stored[1]}T${stored[2]}${fraction}Z`);
}

function ReviveTimestamp(value: RowValue): RowValue {
  if (value instanceof Date || !IsString(value)) {
    return value;
  }
  const date = InstantOf(value);
  return Number.isNaN(date.getTime()) ? value : date;
}

type Revive = (value: RowValue) => RowValue;

/**
 * Revives, in place, the instants a type declares inside a value that was just parsed. Answers
 * nothing for a type that declares none, so most values are not walked.
 */
function ReviverOf(type: SqlType): Revive | undefined {
  switch (type.kind) {
    case "timestamp":
      return ReviveTimestamp;
    case "array": {
      const revive = ReviverOf(type.elem);
      return (
        revive &&
        ((value) =>
          Array.isArray(value) ? value.map((item) => revive(item)) : value)
      );
    }
    case "json":
      return DocumentReviver(type.keys ?? {});
    default:
      return undefined;
  }
}

function DocumentReviver(keys: KeyTypes): Revive | undefined {
  const revivers = Object.entries(keys).flatMap(([name, type]) => {
    const revive = ReviverOf(type);
    return revive ? [{ name, revive }] : [];
  });
  if (revivers.length === 0) {
    return undefined;
  }
  return (value) => {
    if (IsDocument(value)) {
      for (const { name, revive } of revivers) {
        if (Object.hasOwn(value, name)) {
          value[name] = revive(value[name]);
        }
      }
    }
    return value;
  };
}

/** An instant from its text, or a number the driver answers for an infinite one. */
function InstantCell(cell: string | number): RowValue {
  if (IsString(cell)) {
    return InstantOf(cell);
  }
  return Number.isFinite(cell) ? new Date(cell) : cell;
}

type DecodeHeld = (cell: string | number) => RowValue;

export type Decode = (cell: Cell) => RowValue;

/** Decodes a cell that holds a value. A boolean arrives as 1 or 0, as text where the server typed it a `BIGINT`. */
function HeldDecoder(type: SqlType): DecodeHeld {
  switch (type.kind) {
    case "float":
      return Number;
    case "bool":
      return (cell) => Number(cell) !== 0;
    case "timestamp":
      return InstantCell;
    case "text":
      return String;
    case "json":
    case "array": {
      const revive = ReviverOf(type);
      return (cell) => {
        const parsed = JSON_TEXT.parse(String(cell));
        return revive ? revive(parsed) : parsed;
      };
    }
  }
}

/**
 * Decodes the cells of a column as the type the compiler gave it: a number from its text where the
 * server counted it, a boolean from its integer, an instant from its UTC text, JSON from its text.
 */
export function CellDecoder(type: SqlType): Decode {
  const decode = HeldDecoder(type);
  return (cell) => {
    if (cell === null || cell === undefined) {
      return null;
    }
    return Buffer.isBuffer(cell) ? cell.toString("utf8") : decode(cell);
  };
}

/** One cell decoded as {@link CellDecoder} decodes a column's. */
export function DecodeCell(cell: Cell, type: SqlType): RowValue {
  return CellDecoder(type)(cell);
}

/** The document a decoded overflow cell holds, empty where it holds none. */
function OverflowOf(cell: Cell): RowObject {
  if (cell === null || cell === undefined) {
    return {};
  }
  const parsed = JSON_TEXT.parse(String(cell));
  return IsDocument(parsed) ? parsed : {};
}

/**
 * Decodes the stored rows of a table into the documents they hold: the key, the named instance, the
 * declared fields, and the overflow document's keys beside them. A key the overflow holds under a
 * declared field's name or a reserved name is the field's, as the document built in SQL reads it.
 */
export function RowDecoder(
  table: TableModel,
  nullFields: RowSyntax["nullFields"],
): (row: Row) => RowObject {
  const fields = Object.entries(table.fields).map(([name, spec]) => ({
    name,
    column: spec.column,
    decode: CellDecoder(spec.type),
  }));
  return (row) => {
    const document: RowObject = {};
    const id = row.get(ID_COLUMN);
    const instance = row.get(INSTANCE_COLUMN);
    if (id !== null && id !== undefined) {
      document[ID_COLUMN] = String(id);
    }
    if (
      instance !== null &&
      instance !== undefined &&
      instance !== DEFAULT_INSTANCE_ID
    ) {
      document[INSTANCE_COLUMN] = String(instance);
    }
    const overflow = OverflowOf(row.get(EXTRA_COLUMN));
    for (const { name, column, decode } of fields) {
      const value = decode(row.get(column));
      if (value !== null) {
        document[name] = value;
      } else if (nullFields === "null") {
        document[name] = Object.hasOwn(overflow, name) ? overflow[name] : null;
      }
    }
    for (const name of Object.keys(overflow)) {
      if (
        name !== ID_COLUMN &&
        name !== INSTANCE_COLUMN &&
        !Object.hasOwn(table.fields, name)
      ) {
        Object.defineProperty(document, name, {
          value: overflow[name],
          configurable: true,
          enumerable: true,
          writable: true,
        });
      }
    }
    return document;
  };
}
