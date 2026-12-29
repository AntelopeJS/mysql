import type { KeptMembers } from "./kept-members";
import type { Relation } from "./relation";
import type { RowSource } from "./row-source";
import { type Compiled, QualifiedColumn } from "./sql";
import { IsJsonBacked } from "./types";
import { EXTRA_COLUMN, ID_COLUMN, INSTANCE_COLUMN } from "./utils";

/**
 * A member of the document that stages make of a table's row, as that document answers it, or nothing
 * where only the document does: a member a stage computes, or one stored as JSON. A JSON column does
 * not tell an absent value from a null left in the overflow document, and a repeated key of either
 * reads apart once they are merged. An undeclared field is a member of the overflow document alone,
 * and stays the same member of the row's document where no key can repeat. Rows that are no longer a
 * table's, as those MariaDB walks after a bound, have only their document.
 */
export function KeptField(
  relation: Relation,
  member: string,
  kept: KeptMembers,
): Compiled | undefined {
  const { origin } = relation;
  const { aheadOfLookup } = relation.dialect.sql.rows;
  const name = kept.fieldOf(member);
  if (
    !origin ||
    !aheadOfLookup ||
    name === undefined ||
    name === INSTANCE_COLUMN
  ) {
    return undefined;
  }
  const value = relation.source.field(name);
  if (name !== ID_COLUMN && !Object.hasOwn(origin.model.fields, name)) {
    return aheadOfLookup.keysOnce && kept.ofRow ? value : undefined;
  }
  if (IsJsonBacked(value.type)) {
    return undefined;
  }
  if (name === ID_COLUMN) {
    return value;
  }
  const extra = QualifiedColumn(relation.alias, EXTRA_COLUMN);
  const left = kept.byField
    ? undefined
    : relation.dialect.sql.json.member(extra, name);
  const { merged } = kept;
  const sql = aheadOfLookup.documented(value.sql, value.type.kind, {
    left,
    merged,
  });
  return sql === value.sql ? value : { sql, type: value.type };
}

/** Ends a compilation that reads what only the document answers. */
class ReadsDocument extends Error {}

/** A table's row where it reads as the document made of it, and {@link ReadsDocument} elsewhere. */
class KeptFields implements RowSource {
  public constructor(
    private readonly relation: Relation,
    private readonly kept: KeptMembers,
  ) {}

  public field(name: string, def?: Compiled): Compiled {
    const kept = def ? undefined : KeptField(this.relation, name, this.kept);
    if (!kept) {
      throw new ReadsDocument();
    }
    return kept;
  }

  public dynamicField(): never {
    throw new ReadsDocument();
  }

  public toJson(): never {
    throw new ReadsDocument();
  }

  public keyTypes(): never {
    throw new ReadsDocument();
  }
}

/**
 * What `read` makes of the rows of a table, each member read off its column as the document `kept`
 * describes answers it, or nothing where it reads what only that document does.
 */
export function ReadingKept<T>(
  relation: Relation,
  kept: KeptMembers,
  read: (rows: RowSource) => T,
): T | undefined {
  try {
    return read(new KeptFields(relation, kept));
  } catch (error) {
    if (error instanceof ReadsDocument) {
      return undefined;
    }
    throw error;
  }
}
