import { type Sql, sql } from "../../statement";
import { BINARY } from "./text";

/** A value as `JSON.stringify` writes it where its column reads it back from the text. */
type Carried = string | number | boolean | null;

/** A value a statement binds, as one of many in a bound list holds it, and the type it is read back as. */
interface Constant {
  readonly type: Sql;
  readonly carried: Carried;
}

const TEXT = sql`nvarchar(max) ${BINARY}`;
const FLOAT = sql`float`;
const BOOLEAN = sql`bit`;
const INSTANT = sql`datetime2(3)`;

const constants = new WeakMap<Sql, Constant>();

function Recorded(value: Sql, constant: Constant): Sql {
  constants.set(value, constant);
  return value;
}

/** The constant a fragment binds, where the fragment is one and nothing else. */
export function ConstantOf(value: Sql): Constant | undefined {
  return constants.get(value);
}

export function TextConstant(bound: Sql, text: string): Sql {
  return Recorded(bound, { type: TEXT, carried: text });
}

/** JSON carries neither a sign of zero nor a number that is not finite, which are bound alone. */
export function FloatConstant(bound: Sql, value: number): Sql {
  return Number.isFinite(value) && !Object.is(value, -0)
    ? Recorded(bound, { type: FLOAT, carried: value })
    : bound;
}

export function BooleanConstant(bound: Sql, value: boolean): Sql {
  return Recorded(bound, { type: BOOLEAN, carried: value });
}

/** An instant as `datetime2` reads one, without its zone; null for an invalid date. */
export function InstantConstant(bound: Sql, spelled: string | null): Sql {
  return Recorded(bound, { type: INSTANT, carried: spelled });
}
