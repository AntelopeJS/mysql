import type {
  OrderedUpdate,
  RowChange,
  TargetedRows,
  WriteSyntax,
} from "../write-types";
import { PLAIN_KEYED_WRITES, PlainInsert } from "../plain-writes";
import { type Sql, ident, join, sql } from "../../statement";
import type { Flavour } from "./flavour";
import { READ_COMMITTED } from "./session";

const AND = sql` AND `;

function Assignment(alias: string, column: string, value: Sql): Sql {
  return sql`${ident(alias)}.${ident(column)} = ${value}`;
}

/**
 * The server refuses a subquery over the table being written unless the read is materialized
 * first, so the hint keeps the derived table from being merged. Materialized, it holds every row as
 * it was before the statement, whatever order the assignments run in.
 */
function Hint({ readAlias }: TargetedRows): Sql {
  return sql`/*+ NO_MERGE(${ident(readAlias)}) */`;
}

function Derived({ read, readAlias }: TargetedRows): Sql {
  return sql`(${read}) AS ${ident(readAlias)}`;
}

function Matched({ on }: TargetedRows): Sql {
  return join(
    on.map(({ written, selected }) => sql`${written} = ${selected}`),
    AND,
  );
}

function Joined(rows: TargetedRows): Sql {
  return sql`${rows.table} JOIN ${Derived(rows)} ON ${Matched(rows)}`;
}

function Selected(rows: TargetedRows): Sql {
  return sql`EXISTS (SELECT 1 FROM ${Derived(rows)} WHERE ${Matched(rows)})`;
}

/**
 * The rows of {@link Selected}, on a server that may turn that `EXISTS` into a semijoin reading the
 * selected rows first. One row is named by the value of its key, which the key's index finds. Several
 * are matched by `FIRSTMATCH`, the semijoin that reads the written table first.
 */
function SelectedAfterWritten(rows: TargetedRows, isSingle: boolean): Sql {
  if (!isSingle) {
    return sql`EXISTS (SELECT /*+ NO_MERGE(${ident(rows.readAlias)}) SEMIJOIN(FIRSTMATCH) */ 1 FROM ${Derived(rows)} WHERE ${Matched(rows)})`;
  }
  return join(
    rows.on.map(
      ({ written, selected }) =>
        sql`${written} = (SELECT ${Hint(rows)} MIN(${selected}) FROM ${Derived(rows)})`,
    ),
    AND,
  );
}

/**
 * A multiple-table `UPDATE` sets a column reset to a computed `DEFAULT` to its type's zero instead,
 * so that update names its rows with a subquery rather than a join.
 */
function UpdateOf({
  zeroesLateDefaults,
}: Flavour): (rows: TargetedRows, change: RowChange) => Sql {
  return (rows, change) => {
    const { set, where } = change;
    if (change.computedDefault === true) {
      const targeted = zeroesLateDefaults
        ? SelectedAfterWritten(rows, change.isSingle === true)
        : Selected(rows);
      return sql`UPDATE ${Hint(rows)} ${rows.table} SET ${set} WHERE ${join([targeted, ...where], AND)}`;
    }
    const narrowed =
      where.length === 0 ? sql`` : sql` WHERE ${join(where, AND)}`;
    return sql`UPDATE ${Hint(rows)} ${Joined(rows)} SET ${set}${narrowed}`;
  };
}

/** The materialized read holds the document in one more column, which every assignment then reads. */
const Assignments: WriteSyntax["assignments"] = (
  rows,
  columns,
  document,
  values,
) => {
  const read = ident(rows.readAlias);
  const column = ident(document.column);
  return {
    rows: {
      ...rows,
      read: sql`SELECT ${read}.*, ${document.value} AS ${column} FROM (${rows.read}) AS ${read}`,
    },
    set: join(
      values(sql`${read}.${column}`).map((value, position) =>
        Assignment(rows.alias, columns[position], value),
      ),
      sql`, `,
    ),
  };
};

/**
 * A row looks its values up among those of every row of its statement, which 100 rows keep cheaper
 * than the statements they save. The bytes leave room under a `max_allowed_packet` of 1 MiB, though
 * MySQL starts with 64 and MariaDB with 16, and are too few to name the 65,535 values a statement
 * binds at most.
 */
const ORDERED: OrderedUpdate = {
  most: { rows: 100, bytes: 2 ** 19 },
  update: (rows, set, order) =>
    sql`${PLAIN_KEYED_WRITES.updateRows(rows, set)} ORDER BY ${order}`,
};

/**
 * The family's writes. No insert settles a taken key by itself: `ON DUPLICATE KEY UPDATE` fires on
 * any unique key and would rewrite the other row a secondary index collided with.
 *
 * A read inside a write statement takes shared locks, or reads a snapshot: two writes of one row
 * then each wait to upgrade the other's lock, which deadlocks however often it is run again, or
 * each compute from the same old value and lose all but one change. So the read locks.
 */
export const WritesOf = (flavour: Flavour): WriteSyntax => ({
  locksRead: true,
  checksWritten: false,
  transacts: flavour.warnsTooDeep || READ_COMMITTED,
  before: "read",
  assignment: Assignment,
  assignments: Assignments,
  update: UpdateOf(flavour),
  remove: (rows) =>
    sql`DELETE ${Hint(rows)} ${ident(rows.alias)} FROM ${Joined(rows)}`,
  insert: (parts) => PlainInsert(parts, sql`() VALUES ()`),
  answersInserts: false,
  ...PLAIN_KEYED_WRITES,
  ordered: ORDERED,
});
