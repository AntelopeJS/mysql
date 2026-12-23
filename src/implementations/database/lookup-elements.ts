import type { Dialect } from "../../dialect";
import { Identity, type Sql, ident, join, sql } from "../../statement";
import { Cast } from "./coerce";
import type { DecodingContext } from "./context";
import { EqualityKey } from "./json";
import { InstanceLookupColumns } from "./plan";
import type { Relation } from "./relation";
import { FromItem } from "./render";
import { type Compiled, type Equality, QualifiedColumn } from "./sql";
import { IsJsonBacked, OPAQUE } from "./types";
import { ID_COLUMN } from "./utils";

/**
 * The elements of a list key, which the correlation reads as a list of itself where it stores a
 * bare scalar. An object has none, since no column of a scalar type equals one.
 */
function ElementList(dialect: Dialect, local: Sql): Sql {
  const { json } = dialect.sql;
  return sql`(CASE WHEN ${json.is(local, ["array"])} THEN ${local} WHEN ${json.is(local, ["object"])} THEN ${json.emptyArray} ELSE ${json.array([local])} END)`;
}

/** Where a list key's elements are looked up, and the columns of the key that orders the rows found. */
interface Sought extends Equality {
  readonly key: readonly Sql[];
}

/**
 * The column a list key's elements are looked up in, and one element as that column holds it or the
 * engine converts it, cut to the width of `_id` where that is the column. Nothing where the engine
 * needs an index over the column and has none, or where the elements would have to be converted to
 * the type of an external relation's column that no index leads with.
 */
function SoughtIn(
  right: Relation,
  other: Compiled,
  element: Sql,
): Sought | undefined {
  const { table, alias, dialect } = right;
  const { needsIndex, converts } = dialect.sql.rows.among;
  const { native } = other;
  if (native) {
    const { sql: column, bind, lookup } = native;
    if (lookup) {
      return {
        column,
        value: converts ? bind(element, "=") : element,
        key: lookup,
      };
    }
    if (needsIndex || bind(element, "=") !== element) {
      return undefined;
    }
  }
  const [{ column, value }] = EqualityKey(dialect, other, element) ?? [
    { column: other.sql, value: element },
  ];
  const spelled = Identity(column);
  const indexed =
    table && !right.crossInstance ? InstanceLookupColumns(table.plan) : [];
  const lookedUp = indexed.find(
    (name) => spelled === Identity(QualifiedColumn(alias, name)),
  );
  if (needsIndex && !lookedUp) {
    return undefined;
  }
  const { limits } = dialect.names;
  const key = [QualifiedColumn(alias, ID_COLUMN)];
  return lookedUp === ID_COLUMN && limits
    ? { column, value: dialect.sql.scalar.left(value, limits.id), key }
    : { column, value, key };
}

/** The relation read through the keys of the rows `found` holds on, sorted alone. */
function ReadByKey(
  right: Relation,
  found: Sql,
  key: readonly Sql[],
  inKeyOrder: (keys: Sql, alias: string, table: Sql) => Sql,
  context: DecodingContext,
): void {
  const keys = context.nextAlias();
  const parts = key.map((column, part) => ({ column, name: `_key${part}` }));
  const selected = parts.map(
    ({ column, name }) => sql`${column} AS ${ident(name)}`,
  );
  const table = FromItem(right.from, right.alias);
  right.from = inKeyOrder(
    sql`SELECT ${join(selected, sql`, `)} FROM ${table} WHERE ${found} ORDER BY ${join(key, sql`, `)}`,
    keys,
    right.from,
  );
  right.where.push(
    ...parts.map(
      ({ column, name }) => sql`(${column} = ${QualifiedColumn(keys, name)})`,
    ),
  );
}

/** Keeps the rows `found` holds on, in the order of `key` after the terms they have. */
function KeepByKey(
  right: Relation,
  found: Sql,
  key: readonly Sql[],
  context: DecodingContext,
): void {
  const { json, rows } = right.dialect.sql;
  const { inKeyOrder } = rows.among;
  const isOrdered = right.orderBy.length > 0;
  if (inKeyOrder && !right.table && !isOrdered && key.length > 0) {
    ReadByKey(right, found, key, inKeyOrder, context);
    return;
  }
  const descending = isOrdered && json.inPlace?.reversesTies === true;
  right.where.push(found);
  right.orderBy.push(...key.map((column) => ({ sql: column, descending })));
}

/**
 * Narrows a looked-up table to the rows an index finds by the elements of a list key. The
 * correlation still decides the rows. A key of a JSON type is left alone: it also equals a null or
 * a container, which its key columns do not tell apart.
 */
export function NarrowToElements(
  right: Relation,
  other: Compiled,
  local: Compiled,
  context: DecodingContext,
): void {
  const { dialect } = right;
  if (IsJsonBacked(other.type)) {
    return;
  }
  const list = ElementList(dialect, local.sql);
  const walk = dialect.sql.json.walk("elements", list, context.nextAlias());
  const element = Cast(dialect, { sql: walk.value, type: OPAQUE }, other.type);
  const sought = SoughtIn(right, other, element.sql);
  if (!sought) {
    return;
  }
  const { among } = dialect.sql.rows;
  const isConverted = other.native && sought.value !== element.sql;
  const texts =
    other.type.kind === "text" && !isConverted
      ? among.texts?.(list)
      : undefined;
  const found = among.test(
    sought.column,
    texts ?? walk.aggregate(sought.value),
  );
  if (among.ordersById) {
    KeepByKey(right, found, sought.key, context);
  } else {
    right.where.push(found);
  }
}
