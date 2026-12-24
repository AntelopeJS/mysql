import type { Dialect } from "../../dialect";
import { type Sql, ident, join, sql } from "../../statement";
import type { Compiled, NativeOperand } from "./sql";
import { type Ordering, PathReference } from "./json";
import {
  ArrayOf,
  IsJsonBacked,
  IsOpaque,
  JsonOf,
  OPAQUE,
  KeyTypesOf,
  type KeyTypes,
  type SqlType,
} from "./types";

export interface CompiledPair {
  left: Compiled;
  right: Compiled;
  type: SqlType;
  /** One side is a native column and the other was converted to its type, NULL where it cannot be. */
  converted?: boolean;
  /** Where the native columns compared bare hold a value a read answers, which the comparison holds only on. */
  present?: Sql;
}

/**
 * Common type for two operands of the same operator.
 *
 * The bottom type is pulled *toward* the concrete operand, which is what lets a JSON path be
 * compared against a known type rather than as text. Bottom is therefore not absorbing — use
 * {@link UnifyAll} to join a collection of element types, where it must be.
 */
export function Unify(left: SqlType, right: SqlType): SqlType {
  if (IsOpaque(left)) {
    return right;
  }
  if (IsOpaque(right)) {
    return left;
  }
  if (left.kind === right.kind) {
    return UnifySameKind(left, right);
  }
  return OPAQUE;
}

function UnifySameKind(left: SqlType, right: SqlType): SqlType {
  if (left.kind === "array" && right.kind === "array") {
    return ArrayOf(Unify(left.elem, right.elem));
  }
  if (left.kind === "json" && right.kind === "json") {
    return JsonOf(UnifyKeyTypes(left.keys, right.keys));
  }
  return left;
}

function UnifyKeyTypes(
  left?: KeyTypes,
  right?: KeyTypes,
): KeyTypes | undefined {
  if (!left || !right) {
    return undefined;
  }
  const keyTypes: Record<string, SqlType> = {};
  for (const [name, type] of Object.entries(left)) {
    if (Object.hasOwn(right, name)) {
      keyTypes[name] = Unify(type, right[name]);
    }
  }
  return Object.keys(keyTypes).length > 0 ? keyTypes : undefined;
}

/**
 * Common type for values that arrive from *alternative* sources, such as the two halves of a
 * union.
 *
 * Where {@link Unify} intersects two JSON shapes, this takes their union, because every row comes
 * from exactly one side and carries that side's keys. Anything else — two scalars, two arrays, a
 * shaped side against an unshaped one — is {@link Unify}.
 */
export function Widen(left: SqlType, right: SqlType): SqlType {
  const leftKeys = KeyTypesOf(left);
  const rightKeys = KeyTypesOf(right);
  if (!leftKeys || !rightKeys) {
    return Unify(left, right);
  }
  const keyTypes = { ...leftKeys };
  for (const [name, type] of Object.entries(rightKeys)) {
    keyTypes[name] = Object.hasOwn(leftKeys, name)
      ? Unify(leftKeys[name], type)
      : type;
  }
  return JsonOf(keyTypes);
}

/**
 * Rewrites a value as the target type.
 *
 * Reading *out* of JSON is guarded by the value's JSON kind, so a key whose stored values are
 * heterogeneous yields NULL for the ones that do not fit rather than a converted value: the contract
 * compares values of different types as unequal, and a total conversion would make `eq("42")` match
 * a stored number. A read that lands on what a key column holds carries that key column.
 *
 * The value keeps its key and path where the SQL is unchanged, since it is then still that read.
 */
export function Cast(
  dialect: Dialect,
  value: Compiled,
  target: SqlType,
): Compiled {
  const type = value.type;
  if (type.kind === target.kind) {
    return { ...value, type: target };
  }
  if (IsJsonBacked(type) && IsJsonBacked(target)) {
    return { ...value, type: target };
  }
  if (IsJsonBacked(target)) {
    if (IsJsonBacked(type)) {
      return { sql: value.sql, type: OPAQUE };
    }
    return { sql: dialect.sql.json.of(value.sql, type.kind), type: OPAQUE };
  }
  if (IsJsonBacked(type)) {
    return {
      sql: dialect.sql.json.as(value.sql, target.kind),
      type: target,
      key: PathReference(dialect, value, target),
      texts: target.kind === "text" ? TextsOf(dialect, value) : undefined,
    };
  }
  return {
    sql: dialect.sql.scalar.cast(value.sql, target.kind, type.kind),
    type: target,
  };
}

/**
 * Element type for a collection, where the bottom type is absorbing.
 *
 * {@link Unify} alone is not associative, so folding it over three or more element types can
 * re-promote a mixed collection back to a concrete type.
 */
export function UnifyAll(types: SqlType[]): SqlType {
  if (types.length === 0) {
    return OPAQUE;
  }
  return types.reduce((left, right) =>
    IsOpaque(left) || IsOpaque(right) ? OPAQUE : Unify(left, right),
  );
}

/**
 * The two operands of a comparison at their common type.
 *
 * A column of an external relation carries its bare self beside its converted value (see
 * `NativeOperand`). When it meets an operand of its own declared kind, the column stays bare and
 * that operand is converted to the column's type for `operator` instead, which is what lets the
 * database's own index serve the comparison; two such columns of one native type compare bare.
 * Anything else compares by value, as every owned column does.
 */
export function UnifyOperands(
  dialect: Dialect,
  left: Compiled,
  right: Compiled,
  operator: Ordering = "=",
): CompiledPair {
  const type = Unify(left.type, right.type);
  const pair = {
    left: Cast(dialect, left, type),
    right: Cast(dialect, right, type),
    type,
  };
  return NativePair(left, right, pair, operator);
}

/** The operator as seen from the other side, for a native column on the right. */
function Mirrored(operator: Ordering): Ordering {
  switch (operator) {
    case "=":
      return "=";
    case "<":
      return ">";
    case "<=":
      return ">=";
    case ">":
      return "<";
    case ">=":
      return "<=";
  }
}

function NativeSide(native: NativeOperand, type: SqlType): Compiled {
  return { sql: native.sql, type, isNative: true };
}

/** Where every native column a pair compares bare holds a value a read answers, if any may not. */
function Present(...natives: readonly NativeOperand[]): Sql | undefined {
  const present = natives.flatMap((native) =>
    native.present ? [native.present] : [],
  );
  return present.length === 0 ? undefined : sql`(${join(present, sql` AND `)})`;
}

function NativePair(
  left: Compiled,
  right: Compiled,
  pair: CompiledPair,
  operator: Ordering,
): CompiledPair {
  const type = pair.type;
  if (left.native && right.native) {
    if (left.native.type !== right.native.type) {
      return pair;
    }
    return {
      left: NativeSide(left.native, type),
      right: NativeSide(right.native, type),
      type,
      present: Present(left.native, right.native),
    };
  }
  if (left.native && type.kind === left.type.kind) {
    return {
      left: NativeSide(left.native, type),
      right: { sql: left.native.bind(pair.right.sql, operator), type },
      type,
      converted: true,
      present: Present(left.native),
    };
  }
  if (right.native && type.kind === right.type.kind) {
    const mirrored = Mirrored(operator);
    return {
      left: { sql: right.native.bind(pair.left.sql, mirrored), type },
      right: NativeSide(right.native, type),
      type,
      converted: true,
      present: Present(right.native),
    };
  }
  return pair;
}

/**
 * The absence a default answers, which a JSON-backed operand spells two ways.
 * A stored JSON null is a value rather than SQL NULL, so `COALESCE` alone never fires.
 */
function Absent(dialect: Dialect, pair: CompiledPair) {
  if (!IsJsonBacked(pair.type)) {
    return pair.left.sql;
  }
  return dialect.sql.json.present(pair.left.sql);
}

/** A JSON value's texts, where the value is a read or a default over reads (see `Compiled.texts`). */
function TextsOf(
  dialect: Dialect,
  value: Compiled,
): readonly Sql[] | undefined {
  if (value.texts) {
    return value.texts;
  }
  const path = value.path;
  const text =
    path && dialect.sql.json.texts?.member(path.document, ...path.path);
  return text && [text];
}

/** A value of `type`, or `other` where it is SQL NULL. */
export function OrElse(
  { sql: { scalar } }: Dialect,
  value: Sql,
  other: Sql,
  type: SqlType,
): Sql {
  return scalar.orElse
    ? scalar.orElse(value, other, IsJsonBacked(type) ? "json" : type.kind)
    : sql`COALESCE(${value}, ${other})`;
}

/** A JSON value's default, with the value held at `alias` so the statement evaluates it once. */
function HeldDefault(dialect: Dialect, pair: CompiledPair, alias: string) {
  const held = dialect.sql.rows.holdBare(pair.left.sql, alias);
  const present = sql`(SELECT ${dialect.sql.json.present(held.value)} FROM ${held.from} AS ${ident(alias)})`;
  return OrElse(dialect, present, pair.right.sql, pair.type);
}

/** The texts of a JSON value or its default, where both have texts. */
function DefaultedTexts(
  dialect: Dialect,
  pair: CompiledPair,
): readonly Sql[] | undefined {
  if (!IsJsonBacked(pair.type)) {
    return undefined;
  }
  const value = TextsOf(dialect, pair.left);
  const def = TextsOf(dialect, pair.right);
  return value && def && dialect.sql.json.texts?.orDefault(value, def);
}

/**
 * Common type for a value and the default standing in for its absence.
 * Not {@link Unify}: a JSON-backed value keeps its kind and the default is lifted to JSON.
 */
function DefaultType(value: SqlType, def: SqlType): SqlType {
  if (IsJsonBacked(value) && value.kind !== def.kind) {
    return OPAQUE;
  }
  return Unify(value, def);
}

/**
 * A value, or `def` where the value is absent.
 *
 * Wherever the value is present the result is the value, so a key column holding the value holds
 * the result on those rows and is NULL on the others. The result keeps that key column, marked
 * `set`, and the read it falls back from, through which a later cast finds the key column.
 *
 * Given `nextAlias`, a JSON-backed value that is not a read of a stored column is held once in a
 * one-row table: the absence test reads it through `NULLIF`, which evaluates its operand twice, so a
 * chain of defaults each over the one before would otherwise evaluate the first value twice per
 * link. A key read of an earlier link is such a value.
 */
export function WithDefault(
  dialect: Dialect,
  value: Compiled,
  def?: Compiled,
  nextAlias?: () => string,
): Compiled {
  if (!def) {
    return value;
  }
  const type = DefaultType(value.type, def.type);
  const left = Cast(dialect, value, type);
  const pair: CompiledPair = {
    left,
    right: Cast(dialect, def, type),
    type,
  };
  return {
    sql:
      nextAlias && IsJsonBacked(type) && !left.path?.column
        ? HeldDefault(dialect, pair, nextAlias())
        : OrElse(dialect, Absent(dialect, pair), pair.right.sql, type),
    type: pair.type,
    key: left.key && { ...left.key, rows: "set" },
    defaulted: left.path ?? left.defaulted,
    texts: DefaultedTexts(dialect, pair),
  };
}
