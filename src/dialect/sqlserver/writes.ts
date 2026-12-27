import type {
  ConflictSyntax,
  InsertParts,
  RowChange,
  TargetedRows,
  WriteSyntax,
} from "../write-types";
import { Bind, type Sql, ident, join, sql } from "../../statement";
import { ConstantRows, IsNull } from "./rows-source";
import { LockName, WaitForLock } from "./session";
import { SPELLING } from "./spelling";
import { JSON_SYNTAX } from "./sql-json";

const AND = sql` AND `;
const COMMA = sql`, `;
const THEN = sql`; `;

/** What an upsert names the row it could not insert behind, and the merge of two documents its sides. */
const INCOMING = ident("incoming");
const MERGED = "merged";

/** The most rows one `VALUES` holds. */
const ROWS_A_LIST = 1000;

/** A list of columns or values between its parentheses. */
function Listed(items: readonly Sql[]): Sql {
  return sql`(${join(items, COMMA)})`;
}

function Names(columns: readonly string[]): Sql {
  return Listed(columns.map(ident));
}

function Joined({ table, on, read, readAlias }: TargetedRows): Sql {
  const matched = join(
    on.map(({ written, selected }) => sql`${written} = ${selected}`),
    AND,
  );
  return sql`${table} JOIN (${read}) AS ${ident(readAlias)} ON ${matched}`;
}

function Update(rows: TargetedRows, { set, where }: RowChange): Sql {
  const narrowed = where.length === 0 ? sql`` : sql` WHERE ${join(where, AND)}`;
  return sql`UPDATE ${ident(rows.alias)} SET ${set} FROM ${Joined(rows)}${narrowed}`;
}

/**
 * Deletes by seeking each row read. The server otherwise hashes the keys against a scan of every row
 * of the table, and reads all of it to delete a few.
 */
function RemoveOwned({ table, alias, on, read, readAlias }: TargetedRows): Sql {
  const matched = join(
    on.map(({ written, selected }) => sql`${written} = ${selected}`),
    AND,
  );
  return sql`DELETE ${ident(alias)} FROM (${read}) AS ${ident(readAlias)} INNER LOOP JOIN ${table} ON ${matched}`;
}

/** The keys an insert answers, which the server puts in a table first: it answers none itself beside a trigger. */
interface Answer {
  readonly before: Sql;
  readonly output: Sql;
  readonly after: Sql;
}

const WRITTEN = sql`[#written]`;

/** `UNION ALL` leaves out that the server numbers a column, so the table takes the numbers it is given. */
function AnswerOf({ table, answers }: InsertParts): Answer | undefined {
  if (!answers) {
    return undefined;
  }
  const read = new Set<string>();
  const value = answers.value((name) => {
    read.add(name);
    return sql`k.${ident(name)}`;
  });
  const names = join([...read].map(ident), COMMA);
  const none = sql`SELECT TOP (0) ${names} FROM ${table}`;
  const inserted = join(
    [...read].map((name) => sql`inserted.${ident(name)}`),
    COMMA,
  );
  return {
    before: sql`SELECT * INTO ${WRITTEN} FROM (${none} UNION ALL ${none}) AS k`,
    output: sql` OUTPUT ${inserted} INTO ${WRITTEN}`,
    after: sql`SELECT ${value} AS ${ident(answers.as)} FROM ${WRITTEN} AS k; DROP TABLE ${WRITTEN}`,
  };
}

/**
 * The value of a cell in a list of rows, where a bare NULL would be an `int`, which not every column
 * takes: the column of no row is a NULL of its own type.
 */
function Typed(table: Sql, column: string, value: Sql): Sql {
  return IsNull(value)
    ? sql`(SELECT TOP (0) ${ident(column)} FROM ${table})`
    : value;
}

/** The rows of an insert as a table with its columns' names, under `alias`. */
function SourceOf({ table, columns, rows }: InsertParts, alias: Sql): Sql {
  const constant = ConstantRows(columns, rows);
  if (constant) {
    return sql`${constant} AS ${alias}`;
  }
  const tuples = rows.map((row) =>
    Listed(row.map((value, index) => Typed(table, columns[index], value))),
  );
  return sql`(VALUES ${join(tuples, COMMA)}) AS ${alias} ${Names(columns)}`;
}

/** Changes the row that holds a taken key, and inserts the others. The lock covers the keys that are not there. */
function Upsert(
  parts: InsertParts,
  { key, set }: Required<InsertParts>["taken"],
  output: Sql,
): Sql {
  const { table, alias, columns } = parts;
  const target = ident(alias ?? "taken");
  const matched = join(
    key.map(
      (name) => sql`${target}.${ident(name)} = ${INCOMING}.${ident(name)}`,
    ),
    AND,
  );
  const incoming = Listed(
    columns.map((name) => sql`${INCOMING}.${ident(name)}`),
  );
  return sql`MERGE INTO ${table} WITH (HOLDLOCK) AS ${target} USING ${SourceOf(parts, INCOMING)} ON ${matched} WHEN MATCHED THEN UPDATE SET ${set} WHEN NOT MATCHED THEN INSERT ${Names(columns)} VALUES ${incoming}${output};`;
}

/**
 * The inserts of rows that have a value the statement computes, or are one alone. A list that fails
 * undoes the others only under `XACT_ABORT`, which ends with the statement.
 */
function Lists({ table, columns, rows }: InsertParts, output: Sql): Sql {
  const lists: Sql[] = [];
  for (let from = 0; from < rows.length; from += ROWS_A_LIST) {
    const tuples = rows
      .slice(from, from + ROWS_A_LIST)
      .map((row) =>
        Listed(
          rows.length === 1
            ? row
            : row.map((value, index) => Typed(table, columns[index], value)),
        ),
      );
    lists.push(
      sql`INSERT INTO ${table} ${Names(columns)}${output} VALUES ${join(tuples, COMMA)}`,
    );
  }
  return lists.length === 1
    ? lists[0]
    : sql`SET XACT_ABORT ON; BEGIN TRANSACTION; ${join(lists, THEN)}; COMMIT TRANSACTION`;
}

/** A key the row leaves out is the server's to give, so no stored row holds it and nothing is upserted. */
function InsertRows(parts: InsertParts, output: Sql): Sql {
  const { table, columns, rows, taken } = parts;
  if (columns.length === 0) {
    return sql`INSERT INTO ${table}${output} DEFAULT VALUES`;
  }
  if (taken?.key.every((name) => columns.includes(name))) {
    return Upsert(parts, taken, output);
  }
  const constant = rows.length === 1 ? undefined : ConstantRows(columns, rows);
  const names = join(columns.map(ident), COMMA);
  return constant
    ? sql`INSERT INTO ${table} ${Names(columns)}${output} SELECT ${names} FROM ${constant}`
    : Lists(parts, output);
}

function Insert(parts: InsertParts): Sql {
  const answer = AnswerOf(parts);
  if (!answer) {
    return InsertRows(parts, sql``);
  }
  return join(
    [answer.before, InsertRows(parts, answer.output), answer.after],
    THEN,
  );
}

/**
 * How long a write waits for a row before it runs again. The server looks for a deadlock every five
 * seconds, until it finds one. The setting ends with the statement.
 */
const GIVES_UP = sql`SET LOCK_TIMEOUT 250`;

/**
 * The writes of one table that run again go one after the other. Of two transactions in a deadlock the
 * server ends the one of the lower priority: a write's first run before one that runs again, and
 * either before a transaction of someone else's, which has 0 and may not run again.
 */
const FIRST_RUN = sql`SET DEADLOCK_PRIORITY -2`;
const LATER_RUN = sql`SET DEADLOCK_PRIORITY -1`;

const TURNS: WriteSyntax["turns"] = {
  first: (rows, write) => sql`${GIVES_UP}; ${FIRST_RUN}; ${write(rows)}`,
  again: (rows, write) => {
    const name = LockName("turn", Bind(rows.table, SPELLING).sql);
    return sql`${LATER_RUN}; BEGIN TRANSACTION; ${WaitForLock(name, "Transaction")}; ${write(rows)}; COMMIT TRANSACTION`;
  },
};

const CONFLICT: ConflictSyntax = {
  incoming: (column) => sql`${INCOMING}.${ident(column)}`,
  merged: (stored, incoming) =>
    JSON_SYNTAX.shallowMerge(stored, incoming, MERGED),
  together: (statements) => statements,
  answered: (inserts) => inserts,
};

/**
 * Every value a write computes is read off the written row as it was before the statement. The read
 * locks each row it selects against every other writer, so the row it judged is the row the write
 * then changes.
 */
export const WRITES: WriteSyntax = {
  locksRead: true,
  checksWritten: false,
  transacts: false,
  before: "written",
  assignment: (_alias, column, value) => sql`${ident(column)} = ${value}`,
  assignments: (rows, columns, document, values) => {
    const alias = ident(document.alias);
    const column = ident(document.column);
    const read = values(sql`${alias}.${column}`);
    return {
      rows: {
        ...rows,
        table: sql`${rows.table} CROSS APPLY (SELECT ${document.value} AS ${column}) AS ${alias}`,
      },
      set: join(
        columns.map((name, index) => sql`${ident(name)} = ${read[index]}`),
        COMMA,
      ),
    };
  },
  update: Update,
  remove: (rows) => sql`DELETE ${ident(rows.alias)} FROM ${Joined(rows)}`,
  removeOwned: RemoveOwned,
  insert: Insert,
  answersInserts: true,
  updateRows: ({ table, alias, where }, set) =>
    sql`UPDATE ${ident(alias)} SET ${set} FROM ${table} WHERE ${where}`,
  removeRows: ({ table, alias, where }) =>
    sql`DELETE ${ident(alias)} FROM ${table} WHERE ${where}`,
  turns: TURNS,
  conflict: CONFLICT,
};
