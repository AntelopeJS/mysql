import type { ScalarKind } from "../sql-types";
import { type Sql, int, sql } from "../../statement";
import { BINARY } from "./text";

/** A value as `JSON.stringify` writes it where its column reads it back from the text. */
type Carried = string | number | boolean | null;

/** A value a statement binds, as one of many in a bound list holds it, and the type it is read back as. */
export interface Constant {
  readonly type: Sql;
  readonly carried: Carried;
}

/** The longest text SQL Server holds outside `max`, in UTF-16 units; a column of `max` finds no row by an index. */
export const SIZED_TEXT = 4000;
const TEXT = sql`nvarchar(max) ${BINARY}`;
const SHORT_TEXT = sql`nvarchar(${int(SIZED_TEXT)}) ${BINARY}`;
const FLOAT = sql`float`;
const BOOLEAN = sql`bit`;
const INSTANT = sql`datetime2(3)`;

const constants = new WeakMap<Sql, Constant>();

function Recorded(value: Sql, constant: Constant): Sql {
  constants.set(value, constant);
  return value;
}

/** SQL NULL as a value of each kind, which a `CASE` takes where it refuses a bare one. */
export const NULL_OF: Record<ScalarKind, Sql> = {
  text: Recorded(sql`CAST(NULL AS nvarchar(1))`, {
    type: SHORT_TEXT,
    carried: null,
  }),
  float: Recorded(sql`CAST(NULL AS float)`, { type: FLOAT, carried: null }),
  bool: Recorded(sql`CAST(NULL AS bit)`, { type: BOOLEAN, carried: null }),
  timestamp: Recorded(sql`CAST(NULL AS datetime2(3))`, {
    type: INSTANT,
    carried: null,
  }),
};

/** The constant a fragment binds, where the fragment is one and nothing else. */
export function ConstantOf(value: Sql): Constant | undefined {
  return constants.get(value);
}

export function TextConstant(bound: Sql, text: string): Sql {
  const type = text.length > SIZED_TEXT ? TEXT : SHORT_TEXT;
  return Recorded(bound, { type, carried: text });
}

export function IsText({ type }: Constant): boolean {
  return type === TEXT || type === SHORT_TEXT;
}

/** The type of a text no longer than any of them. */
export function WiderOf(left: Constant, right: Constant): Constant {
  return left.type === SHORT_TEXT ? right : left;
}

/** `JSON.stringify` drops the sign of a zero, which goes as text; JSON carries no number that is not finite. */
export function FloatConstant(bound: Sql, value: number): Sql {
  const carried = Object.is(value, -0) ? "-0" : value;
  return Number.isFinite(value)
    ? Recorded(bound, { type: FLOAT, carried })
    : bound;
}

export function BooleanConstant(bound: Sql, value: boolean): Sql {
  return Recorded(bound, { type: BOOLEAN, carried: value });
}

/** An instant as `datetime2` reads one, without its zone; null for an invalid date. */
export function InstantConstant(bound: Sql, spelled: string | null): Sql {
  return Recorded(bound, { type: INSTANT, carried: spelled });
}
