import { ident, sql } from "../../statement";
import { UnifyOperands } from "./coerce";
import type { DecodingContext } from "./context";
import type { Relation } from "./relation";
import { IsLookupColumn, RenderColumns } from "./render";
import { type Compiled, QualifiedColumn } from "./sql";
import { IsJsonBacked } from "./types";
import { ID_COLUMN } from "./utils";
import { Prepare } from "./wrap";

/** As many rows are looked up for less by a scan of the table each, which ends at the row it finds. */
const FEW_ROWS = 2;

function IsFew({ single, idBound, limit }: Relation): boolean {
  return single || idBound || (limit !== undefined && limit <= FEW_ROWS);
}

/** Whether a relation is the rows of one instance of a table, filtered and nothing more. */
function IsFilteredTable(right: Relation): boolean {
  return (
    right.table !== undefined &&
    !right.table.model.external &&
    !right.crossInstance &&
    right.orderBy.length === 0 &&
    right.joins.length === 0
  );
}

/**
 * Narrows a looked-up table to the first row each key of the left rows stands in, on an engine that
 * finds that row in one read of the table, and answers the left rows, each beside its row's id. The
 * left rows are bounded first, since the engine plans the join for as few rows as a bound around it
 * asks for. Nothing where an index serves the key, where few rows are looked up, or where the
 * looked-up query does more than filter a table.
 */
export function WithFirstIds(
  left: Relation,
  right: Relation,
  other: Compiled,
  localKey: string,
  context: DecodingContext,
): Relation | undefined {
  const { dialect } = context;
  const { firstOfKey } = dialect.sql.rows;
  if (
    !firstOfKey ||
    IsFew(left) ||
    left.readsOuterRow ||
    !IsFilteredTable(right)
  ) {
    return undefined;
  }
  const { left: key, type } = UnifyOperands(
    dialect,
    other,
    left.source.field(localKey),
  );
  if (IsJsonBacked(type) || key.key || IsLookupColumn(right, key.sql)) {
    return undefined;
  }
  const bounded = Prepare(left, ["limit", "offset"], context);
  const local = bounded.source.field(localKey);
  const id = QualifiedColumn(right.alias, ID_COLUMN);
  const first = firstOfKey(
    {
      rows: RenderColumns(right, [
        sql`${id} AS ${ident("id")}`,
        sql`${key.sql} AS ${ident("value")}`,
      ]),
      sought: UnifyOperands(dialect, other, local).right.sql,
      kind: type.kind,
    },
    context.nextAlias(),
  );
  bounded.joins.push(first.join);
  right.where.push(sql`(${id} = ${first.value})`);
  return bounded;
}
