import type {
  QueryStage,
  QueryValue,
} from "@antelopejs/interface-database/common";

import { Identity, type Sql, join, sql } from "../../statement";
import { Cast, Unify } from "./coerce";
import type { DecodingContext } from "./context";
import { CompileExpression } from "./expression";
import { DeclaredColumns } from "./fields";
import { ClassifyMember, StageOperand } from "./member";
import { Holds } from "./readings";
import { type Relation, RequireOrigin } from "./relation";
import { FromItem, KeyedIdentities } from "./render";
import { NamedField, type RowSource } from "./row-source";
import { type RootSelection, WalkStages } from "./selection";
import { type Compiled, QualifiedColumn } from "./sql";
import { FIRST_OPERAND } from "./stage";
import { Identical } from "./stages-core";
import { IsJsonBacked } from "./types";
import { ID_COLUMN, INSTANCE_COLUMN } from "./utils";
import {
  FUNCTION_BODY,
  IsLambdaStage,
  ParameterKey,
  type RecordedFunction,
  WithBoundArguments,
} from "./value";

const LEFT_ROW = 0;
const JOINED_ROW = 1;
const FILTERED_ROW = 0;

/**
 * A join condition that is one equality between a read of the left row and a read of the joined
 * row, each operand as the stages that compute it. `joinedFirst` says the joined row's read is the
 * one `eq` was called on.
 */
interface KeyedEquality {
  readonly left: QueryStage[];
  readonly joined: QueryStage[];
  readonly joinedFirst: boolean;
}

/** The stages of a recorded value, where it is a value chain rather than a constant. */
function ChainOf(value: QueryValue): QueryStage[] | undefined {
  const member = ClassifyMember(value);
  return member.kind === "proxy" ? member.value.build() : undefined;
}

/**
 * The lambda parameters a chain reads that no lambda inside it binds, by their keys: those of the
 * condition, and those of any lambda the join is nested in.
 */
function FreeParameters(stages: QueryStage[]): Set<string> {
  const read = new Set<string>();
  const bound = new Set<string>();
  WalkStages(stages, (stage) => {
    if (stage.stage === "arg") {
      read.add(ParameterKey(StageOperand(stage, FIRST_OPERAND)));
    }
    stage.args.forEach((_, index) => {
      const operand = StageOperand(stage, index);
      if (IsLambdaStage(operand)) {
        operand.args[0].forEach((id) => bound.add(ParameterKey(id)));
      }
    });
  });
  return new Set([...read].filter((key) => !bound.has(key)));
}

function ReadsOnly(stages: QueryStage[], key: string): boolean {
  const read = FreeParameters(stages);
  return read.size === 1 && read.has(key);
}

/** Whether a chain is the row parameter `row` read at `_id`, and nothing more. */
function IsIdRead(stages: QueryStage[], row: string): boolean {
  const [parameter, field, ...rest] = stages;
  return (
    rest.length === 0 &&
    parameter?.stage === "arg" &&
    ParameterKey(StageOperand(parameter, FIRST_OPERAND)) === row &&
    field?.stage === "obj_index" &&
    field.args[0] === ID_COLUMN
  );
}

/**
 * Whether a value is one value whatever row `row` is: a constant, or a chain that reads no field of
 * that row. A query or a staged object is never counted, since what it reads is not walked here.
 */
function IsFixedFor(value: QueryValue, row: string): boolean {
  const member = ClassifyMember(value);
  if (member.kind === "proxy") {
    return !FreeParameters(member.value.build()).has(row);
  }
  return member.kind !== "query" && member.kind !== "staged";
}

/**
 * Whether a filter's predicate is `row.key("_id").eq(value)` with a value that is one value whatever
 * the row, which names at most one row of an instance.
 */
export function ComparesIdWithOneValue(predicate: RecordedFunction): boolean {
  const body = ChainOf(predicate.args[FUNCTION_BODY]);
  const last = body?.at(-1);
  if (!body || last?.stage !== "eq" || last.args.length !== 1) {
    return false;
  }
  const row = ParameterKey(predicate.args[0][FILTERED_ROW]);
  return (
    IsIdRead(body.slice(0, -1), row) &&
    IsFixedFor(StageOperand(last, FIRST_OPERAND), row)
  );
}

/**
 * The condition split at its equality, where it is `a.eq(b)` with one operand reading only the left
 * row and the other only the joined row; anything else answers nothing.
 */
function KeyedEqualityOf(
  condition: RecordedFunction,
): KeyedEquality | undefined {
  const body = ChainOf(condition.args[FUNCTION_BODY]);
  const last = body?.at(-1);
  if (!body || last?.stage !== "eq" || last.args.length !== 1) {
    return undefined;
  }
  const receiver = body.slice(0, -1);
  const argument = ChainOf(StageOperand(last, FIRST_OPERAND));
  if (!argument) {
    return undefined;
  }
  const [left, joined] = [LEFT_ROW, JOINED_ROW].map((row) =>
    ParameterKey(condition.args[0][row]),
  );
  if (ReadsOnly(receiver, joined) && ReadsOnly(argument, left)) {
    return { left: argument, joined: receiver, joinedFirst: true };
  }
  if (ReadsOnly(receiver, left) && ReadsOnly(argument, joined)) {
    return { left: receiver, joined: argument, joinedFirst: false };
  }
  return undefined;
}

/**
 * The query being joined, the FROM item that brings it in, and the condition its rows join on. The
 * item names the relation at its alias, or more where a join needs it.
 */
export interface JoinedSide {
  readonly relation: Relation;
  readonly item: Sql;
  readonly on: Sql;
  /** Whether an index looks each of its rows up by what the condition names. */
  readonly looksUp: boolean;
  /** A column that is SQL NULL only where no row matched; absent where `_id` is that column. */
  readonly present?: Sql;
}

/** Whether a value is a column of the table read as stored, which costs no more read again. */
function IsStoredColumn(table: Relation, value: Sql): boolean {
  const text = Identity(value);
  const columns = [ID_COLUMN, ...DeclaredColumns(RequireOrigin(table).model)];
  return columns.some(
    (column) => Identity(QualifiedColumn(table.alias, column)) === text,
  );
}

/** The reads an index looks a row of the table up by within an instance, where it is built over an expression. */
export function IndexedReads(table: Relation): Compiled[] {
  return RequireOrigin(table).plan.indexes.flatMap(({ parts }) => {
    const part = parts.find((one) => one.kind !== "instance");
    return part?.kind === "expression"
      ? [NamedField(table.dialect, table.source, part.field)]
      : [];
  });
}

function IsIndexed(table: Relation, value: Sql): boolean {
  const text = Identity(value);
  return IndexedReads(table).some((read) => Identity(read.sql) === text);
}

const KEY_COLUMN = "_key";
const HASH_COLUMN = "_hash";

/**
 * The table joined through a derived table of the identities of its rows in the instance, each with
 * the joined row's operand of the equality computed once, and the equality on that column; the
 * table itself is joined back by its primary key, so the derived table holds no document. An operand
 * that compares as JSON is held as its JSON hash instead, which the join buffer compares with each
 * left row's, kept from an index whose build costs more than a few left rows save; the equality
 * reads the joined row's operand again only for the rows that share a hash. Answers nothing where
 * the engine computes the operand once per row already, where the operand is a stored column or an
 * expression an index holds, or where `leftRows`, the most rows the left side can hold where the compiler knows it, is one, since
 * each pair is then one row.
 */
export function KeyedSide(
  condition: RecordedFunction,
  root: RootSelection,
  left: RowSource,
  context: DecodingContext,
  leftRows: number | undefined,
): JoinedSide | undefined {
  const { dialect } = context;
  const keyedJoin = dialect.sql.rows.keyedJoin;
  const equality = keyedJoin ? KeyedEqualityOf(condition) : undefined;
  if (!keyedJoin || !equality) {
    return undefined;
  }
  const table = root.relation;
  const [own, other] = WithBoundArguments(
    condition,
    context,
    [left, table.source],
    () => [
      CompileExpression(equality.joined, context),
      CompileExpression(equality.left, context),
    ],
  );
  const type = Unify(own.type, other.type);
  const key = Cast(dialect, own, type).sql;
  if (IsStoredColumn(table, key) || IsIndexed(table, key)) {
    return undefined;
  }
  const hashed = IsJsonBacked(type);
  if (hashed && leftRows !== undefined && leftRows <= 1) {
    return undefined;
  }
  const keys = context.nextAlias();
  const select = KeyedIdentities(
    table,
    hashed ? { [HASH_COLUMN]: keyedJoin.jsonHash(key) } : { [KEY_COLUMN]: key },
  );
  const identity = [INSTANCE_COLUMN, ID_COLUMN].map(
    (column) =>
      sql`${QualifiedColumn(table.alias, column)} = ${QualifiedColumn(keys, column)}`,
  );
  const column: Compiled = hashed
    ? own
    : { sql: QualifiedColumn(keys, KEY_COLUMN), type };
  const matched = equality.joinedFirst
    ? Identical(dialect, column, other)
    : Identical(dialect, other, column);
  const on = Holds(dialect, matched);
  const hash = QualifiedColumn(keys, HASH_COLUMN);
  const lookup = sql`${keyedJoin.unindexed(hash)} = ${keyedJoin.jsonHash(Cast(dialect, other, type).sql)}`;
  return {
    relation: table,
    item: sql`(${FromItem(sql`(${keyedJoin.unmerged(select)})`, keys)} JOIN ${FromItem(table.from, table.alias)} ON ${join(identity, sql` AND `)})`,
    on: hashed ? sql`(${lookup} AND ${on})` : sql`(${on})`,
    looksUp: false,
  };
}
