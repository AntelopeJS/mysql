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

function Targeted(rows: TargetedRows): Sql {
  return sql`(${Keys(rows.on, "written")}) IN (${Selected(rows)})`;
}

/**
 * How long a write waits for a row before it runs again, locking its rows in order. The server looks
 * for a deadlock only after `deadlock_timeout`, a second by default, which only a superuser sets.
 * The setting ends with the statement's transaction, and a subquery of its own runs before the
 * statement reaches a row.
 */
const GIVES_UP = sql`(SELECT set_config('lock_timeout', '250ms', true)) IS NOT NULL`;

/**
 * A write that runs again locks its rows in the order of their key, then changes them. Locking each
 * row first costs a bulk write up to half its time, so only a write held up does it.
 */
const TURNS: WriteSyntax["turns"] = {
  first: (rows, write) =>
    write({ ...rows, read: sql`${Selected(rows)} WHERE ${GIVES_UP}` }),
  again: (rows, write) => {
    const keys = Keys(rows.on, "written");
    return write({
      ...rows,
      read: sql`SELECT ${keys} FROM ${rows.table} WHERE ${Targeted(rows)} ORDER BY ${keys} FOR UPDATE`,
    });
  },
};

function Update(rows: TargetedRows, { set, where }: RowChange): Sql {
  return sql`UPDATE ${rows.table} SET ${set} WHERE ${join([Targeted(rows), ...where], AND)}`;
}

function Remove(rows: TargetedRows): Sql {
  return sql`DELETE FROM ${rows.table} WHERE ${Targeted(rows)}`;
}

/**
 * True of every key, though the planner counts a third of the rows for each column. It prices a lookup
 * in the primary key as a read from disk, and with all the keys counted reads the whole table to
 * delete one row in a hundred. With a ninth counted it does from about one in twenty, where that is as
 * fast. The "C" collation keeps it from reading an index of the module for the condition.
 */
function Undercounted(on: readonly RowMatch[]): Sql {
  return join(
    on.map(({ selected }) => sql`${selected} COLLATE "C" >= (SELECT '')`),
    AND,
  );
}

/**
 * Lets the hash table of the keys take 8 times `work_mem`, or what the server allows where that is
 * more. The server sizes the table for the keys counted, and splits it again on disk as more arrive,
 * which makes a large delete slower. The setting ends with the statement's transaction.
 */
const HOLDS_KEYS = sql`(SELECT set_config('hash_mem_multiplier', greatest(current_setting('hash_mem_multiplier')::float8, 8)::text, true)) IS NOT NULL`;

/**
 * Within one instance, takes the keys read as one array, which the primary key finds row by row. A
 * join with them reads the whole table where the planner hashes it. The keys are read once, so a row
 * that left the selection while the statement waited for it is still deleted, as `Remove` deletes it.
 * Rows of several instances are named by pairs, which no array of an index condition holds.
 */
function RemoveOwned(rows: TargetedRows, instance?: Sql): Sql {
  if (instance === undefined) {
    return sql`DELETE FROM ${rows.table} WHERE (${Keys(rows.on, "written")}) IN (${Selected(rows)} WHERE ${Undercounted(rows.on)} AND ${HOLDS_KEYS})`;
  }
  const [byInstance, byId] = rows.on;
  const ids = sql`SELECT ${byId.selected} FROM (${rows.read}) AS ${ident(rows.readAlias)}`;
  return sql`DELETE FROM ${rows.table} WHERE ${byInstance.written} = ${instance} AND ${byId.written} = ANY (ARRAY(${ids}))`;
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
  transacts: false,
  before: "written",
  assignment: Assignment,
  assignments: Assignments,
  update: Update,
  remove: Remove,
  removeOwned: RemoveOwned,
  insert: (parts) => PlainInsert(parts, sql`DEFAULT VALUES`),
  answersInserts: true,
  ...PLAIN_KEYED_WRITES,
  turns: TURNS,
  conflict: CONFLICT,
};
