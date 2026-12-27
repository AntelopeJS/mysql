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

function Keys(on: readonly RowMatch[], side: "written" | "selected"): Sql {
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
 *
 * {@link Matches} raises the price of a lookup by half for a {@link RowMatch.shared} column, so two
 * thirds of the keys are counted there.
 */
function Undercounted(on: readonly RowMatch[]): Sql {
  return join(
    on.flatMap(({ selected, shared }) => {
      const text = sql`${selected}::text COLLATE "C"`;
      const third = sql`${text} >= (SELECT '')`;
      return shared ? [third, sql`(${text} < (SELECT '')) IS FALSE`] : [third];
    }),
    AND,
  );
}

/**
 * Lets the hash table of the keys take 8 times `work_mem`, or what the server allows where that is
 * more. The server sizes the table for the keys counted, and splits it again on disk as more arrive,
 * which makes a large write slower. It stands outside the select of the keys, which the server runs
 * only once it has sized the table. The setting ends with the statement's transaction.
 */
const HOLDS_KEYS = sql`(SELECT set_config('hash_mem_multiplier', greatest(current_setting('hash_mem_multiplier')::float8, 8)::text, true)) IS NOT NULL`;

const SELECTED = ident("selected");
const KEYS = ident("keys");

function KeyName(position: number): Sql {
  return ident(`k${position}`);
}

/**
 * What matches the written row to its key. Where the statistics count one row for each value of a
 * {@link RowMatch.shared} column, any index that starts with it looks as good as the primary key, and
 * would read every row that shares the value for each key. Compared with its value given twice, the
 * column counts two rows, so only the index that holds the whole key counts one. A hash join takes no
 * such comparison, so the column is also compared under a collation no index has.
 */
function Matches(on: readonly RowMatch[]): Sql[] {
  return on.flatMap(({ written, shared }, position) => {
    const key = sql`${KEYS}.${KeyName(position)}`;
    return shared
      ? [
          sql`${written} = ANY (ARRAY[${key}, ${key}])`,
          sql`${written} COLLATE "C" = ${key} COLLATE "C"`,
        ]
      : [sql`${written} = ${key}`];
  });
}

/**
 * What the written row meets, beside {@link KEYS} where the conditions do not select the rows by
 * themselves. The server checks it again on a row that changed while the write waited for it, but does
 * not select the keys again, so the conditions of the read stand on the row itself where it has a
 * {@link TargetedRows.selection}. Conditions that select the rows by themselves also need no join of
 * the table with itself, which the server may run as one scan of the instance per row where its
 * statistics are older than the rows.
 *
 * A read that bounds its rows needs their keys as well. A `CASE` then keeps the planner from reading
 * an index for the conditions, which would bring that scan per row back.
 */
function Targeted({ selection, on }: TargetedRows): readonly Sql[] {
  if (selection?.isWhole) {
    return selection.conditions;
  }
  const matched = [HOLDS_KEYS, ...Matches(on)];
  return selection === undefined || selection.conditions.length === 0
    ? matched
    : [
        ...matched,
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
const GIVES_UP = sql`SELECT set_config('lock_timeout', '250ms', true)`;

/** True once the server has locked the rows in the order of their key, which it does before it reads on. */
function IsLocked(rows: TargetedRows, from: Sql): Sql {
  return sql`(SELECT COUNT(*) FROM (SELECT 1 FROM ${from}${Where(Targeted(rows))} ORDER BY ${Keys(rows.on, "written")} FOR UPDATE OF ${ident(rows.alias)}) AS ${ident(rows.readAlias)}) IS NOT NULL`;
}

/**
 * The keys of the rows to write, as a table beside the written one, behind `clause`. None where the
 * conditions of {@link Targeted} select the rows alone. The keys are computed once and kept: where the
 * planner counts about one row in a full table, it would otherwise run the read again for each row of
 * the table. A write that locks its rows first takes them from the same keys.
 */
function KeysOf(clause: Sql, rows: TargetedRows): Sql {
  if (rows.selection?.isWhole) {
    return sql``;
  }
  const names = Tuple(rows.on.map((_, position) => KeyName(position)));
  const keys = sql`${KEYS} ${names}`;
  const locked = rows.locksFirst
    ? sql` WHERE ${IsLocked(rows, sql`${rows.table}, ${SELECTED} AS ${keys}`)}`
    : sql``;
  return sql` ${clause} (WITH ${SELECTED} AS MATERIALIZED (${Selected(rows)} WHERE ${Undercounted(rows.on)}) SELECT * FROM ${SELECTED}${locked}) AS ${keys}`;
}

/**
 * A write that runs again locks its rows in the order of their key, then changes them. Locking each
 * row first costs a bulk write up to half its time, so only a write held up does it.
 */
const TURNS: WriteSyntax["turns"] = {
  givesUp: GIVES_UP,
  first: (rows, write) => write(After(sql`(${GIVES_UP}) IS NOT NULL`, rows)),
  again: (rows, write) =>
    write(
      rows.selection?.isWhole
        ? After(IsLocked(rows, rows.table), rows)
        : { ...rows, locksFirst: true },
    ),
};

function Update(rows: TargetedRows, { set, where }: RowChange): Sql {
  return sql`UPDATE ${rows.table} SET ${set}${KeysOf(sql`FROM`, rows)}${Where([...Targeted(rows), ...where])}`;
}

function Remove(rows: TargetedRows): Sql {
  return sql`DELETE FROM ${rows.table}${KeysOf(sql`USING`, rows)}${Where(Targeted(rows))}`;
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
