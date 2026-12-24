import type {
  ConflictSyntax,
  RowChange,
  RowMatch,
  TargetedRows,
  WriteSyntax,
} from "../write-types";
import { PLAIN_KEYED_WRITES, PlainInsert } from "../plain-writes";
import { type Sql, ident, int, join, sql } from "../../statement";

const AND = sql` AND `;
const COMMA = sql`, `;
const POSITION = ident("position");

/** A `SET` names a column bare: PostgreSQL refuses one behind the table's alias. */
function Assignment(_alias: string, column: string, value: Sql): Sql {
  return sql`${ident(column)} = ${value}`;
}

function Tuple(items: readonly Sql[]): Sql {
  return sql`(${join(items, COMMA)})`;
}

function Keys(on: readonly RowMatch[], side: keyof RowMatch): Sql {
  return join(
    on.map((match) => match[side]),
    COMMA,
  );
}

function Selected({ on, read, readAlias }: TargetedRows): Sql {
  return sql`SELECT ${Keys(on, "selected")} FROM (${read}) AS ${ident(readAlias)}`;
}

/**
 * True of every key, though the planner counts a third of the rows for each column. It prices a lookup
 * in the primary key as a read from disk, and with all the keys counted reads the whole table to
 * write one row in a hundred. With a ninth counted it does from about one in twenty, where that is as
 * fast. The "C" collation keeps it from reading an index of the module for the condition.
 */
function Undercounted(on: readonly RowMatch[]): Sql {
  return join(
    on.map(({ selected }) => sql`${selected}::text COLLATE "C" >= (SELECT '')`),
    AND,
  );
}

/**
 * Lets the hash table of the keys take 8 times `work_mem`, or what the server allows where that is
 * more. The server sizes the table for the keys counted, and splits it again on disk as more arrive,
 * which makes a large write slower. The setting ends with the statement's transaction.
 */
const HOLDS_KEYS = sql`(SELECT set_config('hash_mem_multiplier', greatest(current_setting('hash_mem_multiplier')::float8, 8)::text, true)) IS NOT NULL`;

/**
 * Has the keys the read selects. They are computed once and kept: where the planner counts about one
 * row in a full table, it would otherwise run the read again for each row of the table.
 */
function Keyed(rows: TargetedRows): Sql {
  return sql`(${Keys(rows.on, "written")}) IN (WITH selected AS MATERIALIZED (${Selected(rows)} WHERE ${Undercounted(rows.on)} AND ${HOLDS_KEYS}) SELECT * FROM selected)`;
}

/**
 * What the written row meets. The server checks it again on a row that changed while the write waited
 * for it, but does not select the keys again, so the conditions of the read stand on the row itself
 * where it has a {@link TargetedRows.selection}. Conditions that select the rows by themselves also need
 * no join of the table with itself, which the server may run as one scan of the instance per row where
 * its statistics are older than the rows.
 *
 * A read that bounds its rows needs their keys as well. A `CASE` then keeps the planner from reading
 * an index for the conditions, which would bring that scan per row back.
 */
function Targeted(rows: TargetedRows): readonly Sql[] {
  const { selection } = rows;
  if (selection?.isWhole) {
    return selection.conditions;
  }
  return selection === undefined || selection.conditions.length === 0
    ? [Keyed(rows)]
    : [
        Keyed(rows),
        sql`(CASE WHEN ${join(selection.conditions, AND)} THEN TRUE END)`,
      ];
}

function Where(conditions: readonly Sql[]): Sql {
  return conditions.length === 0 ? sql`` : sql` WHERE ${join(conditions, AND)}`;
}

/** The rows, none of them reached before the server has run the subquery of `isDone`, which is always true. */
function After(isDone: Sql, rows: TargetedRows): TargetedRows {
  const { selection } = rows;
  return selection?.isWhole
    ? {
        ...rows,
        selection: {
          ...selection,
          conditions: [isDone, ...selection.conditions],
        },
      }
    : { ...rows, read: sql`${Selected(rows)} WHERE ${isDone}` };
}

/**
 * How long a write waits for a row before it runs again, locking its rows in order. The server looks
 * for a deadlock only after `deadlock_timeout`, a second by default, which only a superuser sets.
 * The setting ends with the statement's transaction.
 */
const GIVES_UP = sql`(SELECT set_config('lock_timeout', '250ms', true)) IS NOT NULL`;

function Locked(rows: TargetedRows, selected: Sql): Sql {
  return sql`SELECT ${selected} FROM ${rows.table}${Where(Targeted(rows))} ORDER BY ${Keys(rows.on, "written")} FOR UPDATE`;
}

/**
 * A write that runs again locks its rows in the order of their key, then changes them. Locking each
 * row first costs a bulk write up to half its time, so only a write held up does it. Rows that
 * conditions select alone are found by them again, and rows chosen with a bound by the keys locked,
 * which the planner already counts low. The locked keys are kept for the reason those of {@link Keyed} are.
 */
const TURNS: WriteSyntax["turns"] = {
  first: (rows, write) => write(After(GIVES_UP, rows)),
  again: (rows, write) =>
    write(
      rows.selection?.isWhole
        ? After(
            sql`(SELECT COUNT(*) FROM (${Locked(rows, sql`1`)}) AS ${ident(rows.readAlias)}) IS NOT NULL`,
            rows,
          )
        : {
            ...rows,
            selection: {
              isWhole: true,
              conditions: [
                HOLDS_KEYS,
                sql`(${Keys(rows.on, "written")}) IN (WITH locked AS MATERIALIZED (${Locked(rows, Keys(rows.on, "written"))}) SELECT * FROM locked)`,
              ],
            },
          },
    ),
};

function Update(rows: TargetedRows, { set, where }: RowChange): Sql {
  return sql`UPDATE ${rows.table} SET ${set}${Where([...Targeted(rows), ...where])}`;
}

function Remove(rows: TargetedRows): Sql {
  return sql`DELETE FROM ${rows.table}${Where(Targeted(rows))}`;
}

/** `OFFSET 0` keeps the planner from copying the document into the read of each column. */
const Assignments: WriteSyntax["assignments"] = (
  rows,
  columns,
  document,
  values,
) => {
  const names = columns.map((column) => ident(column));
  const target = names.length === 1 ? names[0] : Tuple(names);
  const alias = ident(document.alias);
  const column = ident(document.column);
  const read = join(values(sql`${alias}.${column}`), COMMA);
  return {
    rows,
    set: sql`${target} = (SELECT ${read} FROM (SELECT ${document.value} AS ${column} OFFSET 0) AS ${alias})`,
  };
};

/** Writes that share no column list run as the members of one `WITH`, in one round trip. */
function Together(statements: readonly Sql[]): Sql {
  if (statements.length === 1) {
    return statements[0];
  }
  const named = statements.map(
    (statement, index) => sql`${ident(`g${index}`)} AS (${statement})`,
  );
  return sql`WITH ${join(named, COMMA)} SELECT 1`;
}

/** Each insert is a member of one `WITH`, numbered, so the statement states the order it answers in. */
function Answered(inserts: readonly Sql[], column: string): Sql {
  if (inserts.length === 1) {
    return inserts[0];
  }
  const members = inserts.map(
    (insert, index) => sql`${ident(`i${index}`)} AS (${insert})`,
  );
  const answers = inserts.map(
    (_, index) =>
      sql`SELECT ${int(index)} AS ${POSITION}, ${ident(column)} FROM ${ident(`i${index}`)}`,
  );
  return sql`WITH ${join(members, COMMA)} ${join(answers, sql` UNION ALL `)} ORDER BY ${POSITION}`;
}

const CONFLICT: ConflictSyntax = {
  incoming: (column) => sql`EXCLUDED.${ident(column)}`,
  merged: (stored, incoming) => sql`(${stored} || ${incoming})`,
  together: (statements) => [Together(statements)],
  answered: (inserts, column) => [Answered(inserts, column)],
};

export const WRITES: WriteSyntax = {
  locksRead: false,
  checksWritten: true,
  transacts: false,
  before: "written",
  assignment: Assignment,
  assignments: Assignments,
  update: Update,
  remove: Remove,
  insert: (parts) => PlainInsert(parts, sql`DEFAULT VALUES`),
  answersInserts: true,
  ...PLAIN_KEYED_WRITES,
  turns: TURNS,
  conflict: CONFLICT,
};
