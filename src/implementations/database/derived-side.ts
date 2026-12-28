import type { InPlaceSyntax } from "../../dialect/sql-in-place-types";
import { int, type Sql, sql } from "../../statement";
import type { DecodingContext } from "./context";
import type { Relation } from "./relation";
import { Nested, NestedBeside } from "./render";
import type { RowSource } from "./row-source";
import type { Compiled } from "./sql";
import type { KeyTypes } from "./types";
import { ID_COLUMN } from "./utils";
import { Walked } from "./wrap";

/** A derived table a join brings in, and a column that is SQL NULL only where no row matched; absent where `_id` is that column. */
export interface DerivedSide {
  readonly relation: Relation;
  readonly present?: Sql;
}

/** The rows of `value` as a derived table, each beside a constant where they are of an external relation with no key. */
export function NestedSide(
  value: Relation,
  context: DecodingContext,
): DerivedSide {
  const external = value.origin?.model.external;
  if (!external || external.key) {
    return { relation: Nested(value, context) };
  }
  const { relation, columns } = NestedBeside(
    value,
    [int(1)],
    "_present",
    context,
  );
  return { relation, present: columns[0] };
}

export function WalkedSide(
  value: Relation,
  inPlace: InPlaceSyntax,
  context: DecodingContext,
): DerivedSide {
  const { relation, rowNumber } = Walked(value, inPlace, context);
  return { relation, present: rowNumber };
}

/**
 * A row whose *document* is SQL NULL when the row is missing, which is what a missed `LEFT JOIN`
 * row reads as: a field of one is already SQL NULL, where the document over its columns would be
 * `{}`. `present`, never NULL on a row that is there, is the test.
 */
class NullableRowSource implements RowSource {
  public constructor(
    private readonly inner: RowSource,
    private readonly present: Sql,
  ) {}

  public field(name: string, def?: Compiled): Compiled {
    return this.inner.field(name, def);
  }

  public dynamicField(key: Compiled, def?: Compiled): Compiled {
    return this.inner.dynamicField(key, def);
  }

  public toJson(): Compiled {
    const document = this.inner.toJson();
    return {
      sql: sql`(CASE WHEN ${this.present} IS NOT NULL THEN ${document.sql} END)`,
      type: document.type,
    };
  }

  public keyTypes(): KeyTypes | undefined {
    return this.inner.keyTypes();
  }
}

/**
 * The source the mapper reads the right row through, wrapped only where a missed row is possible.
 * A value-mode right needs no wrapper: its projected column is SQL NULL on a miss.
 */
export function MapperSource(
  { relation: { source, origin }, present }: DerivedSide,
  mayMiss: boolean,
): RowSource {
  if (!mayMiss || !origin) {
    return source;
  }
  return new NullableRowSource(source, present ?? source.field(ID_COLUMN).sql);
}
