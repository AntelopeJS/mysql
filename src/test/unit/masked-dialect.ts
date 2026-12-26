import { DIALECTS, type Dialect } from "../../dialect";
import type {
  CompilerSyntax,
  Int32Syntax,
  JsonSyntax,
  LogicSyntax,
  RegexSyntax,
  ScalarSyntax,
} from "../../dialect/sql-types";
import type { RowSyntax } from "../../dialect/sql-row-types";
import type { TimeSyntax } from "../../dialect/sql-time-types";
import type { RowMatch, WriteSyntax } from "../../dialect/write-types";
import { type Sql, join, sql } from "../../statement";

/**
 * What a masked member answers: an inert marker around the fragments it was handed, which are the
 * compiler's own text, and nothing it spelled itself.
 */
function Marked(...parts: Sql[]): Sql {
  return sql`D(${join(parts, sql`, `)})`;
}

function Present(fragment: Sql | undefined): Sql[] {
  return fragment ? [fragment] : [];
}

const MASKED_JSON: JsonSyntax = {
  member: (document) => Marked(document),
  texts: {
    member: (document) => Marked(document),
    orDefault: (value, def) => [...value, ...def],
  },
  dynamicMember: (document, key) => Marked(document, key),
  is: (value) => Marked(value),
  as: (value) => Marked(value),
  compare: (left, right) => Marked(left, right),
  same: (left, right) => Marked(left, right),
  canonicalNumber: (value) => Marked(value),
  order: (value) => [Marked(value)],
  keyColumns: {
    name: (words) => words.join("_"),
    budgetBytes: 3072,
    bytesPerChar: 4,
    held: (_read, value) => Marked(value),
    ranks: { null: 0, number: 1, string: 2, object: 3, array: 4, boolean: 5 },
    tagged: (_rank, text) => Marked(...Present(text)),
  },
  of: (value) => Marked(value),
  parse: (text) => Marked(text),
  text: (value) => Marked(value),
  null: Marked(),
  present: (value) => Marked(value),
  absent: (value) => Marked(value),
  emptyObject: Marked(),
  emptyArray: Marked(),
  object: (entries) => Marked(...entries.map(([, value]) => value)),
  objectText: (entries) => Marked(...entries.map(([, value]) => value)),
  array: (items) => Marked(...items),
  document: (members, overflow) =>
    Marked(...members.map((member) => member.value), ...Present(overflow)),
  removeKeys: (document) => Marked(document),
  without: (value) => Marked(value),
  setKeys: (document, entries) =>
    Marked(document, ...entries.map(([, value]) => value)),
  hasKey: (document) => Marked(document),
  includes: (array, element) => Marked(array, element),
  keyHolds: (key, value) => Marked(key, value),
  indexedElements: (column) => Marked(column),
  truthy: (value) => Marked(value),
  collect: (element, order, _distinct, kept) =>
    Marked(element, ...Present(order), ...Present(kept)),
  collectsDistinct: true,
  length: (container) => Marked(container),
  at: (array, position) => Marked(array, position),
  concatArrays: (left, right) => Marked(left, right),
  shallowMerge: (left, right) => Marked(left, right),
  split: (text) => Marked(text),
  walk: (_kind, source) => ({
    from: Marked(source),
    ordinal: Marked(),
    value: Marked(),
    aggregate: (operand, reduce, where) =>
      Marked(source, reduce(operand), ...Present(where)),
    select: (selected, where) => Marked(source, selected, ...Present(where)),
  }),
};

const MASKED_INT32: Int32Syntax = {
  read: (value) => Marked(value),
  and: (left, right) => Marked(left, right),
  or: (left, right) => Marked(left, right),
  xor: (left, right) => Marked(left, right),
  not: (value) => Marked(value),
  shiftLeft: (value, count) => Marked(value, count),
  shiftRight: (value, count) => Marked(value, count),
  shiftRightUnsigned: (value, count) => Marked(value, count),
};

const MASKED_REGEX: RegexSyntax = {
  matchesRendering: false,
  translate: (pattern) => pattern,
  matches: (text, pattern) => Marked(text, pattern),
};

const MASKED_LOGIC: LogicSyntax = {
  truth: (condition) => Marked(condition),
  decided: (condition) => Marked(condition),
  holds: (value) => Marked(value),
  certain: (condition) => Marked(condition),
  untrue: (condition) => Marked(condition),
  always: Marked(),
  never: Marked(),
};

const MASKED_SCALAR: ScalarSyntax = {
  cast: (value) => Marked(value),
  bind: {
    text: () => Marked(),
    float: () => Marked(),
    bool: () => Marked(),
    timestamp: () => Marked(),
    json: () => Marked(),
  },
  parseNumber: (text) => Marked(text),
  boolNumber: (value) => Marked(value),
  modulo: (left, right) => Marked(left, right),
  canonicalFloat: (value) => Marked(value),
  documentFloat: (value) => Marked(value),
  exactText: (value) => Marked(value),
  truncate: (value) => Marked(value),
  ceiling: (value) => Marked(value),
  greatest: (left, right) => Marked(left, right),
  least: (left, right) => Marked(left, right),
  characters: (text) => Marked(text),
  upper: (text) => Marked(text),
  lower: (text) => Marked(text),
  concat: (parts) => Marked(...parts),
  left: (text) => Marked(text),
  logic: MASKED_LOGIC,
  int32: MASKED_INT32,
  regex: MASKED_REGEX,
};

const MASKED_TIME: TimeSyntax = {
  part: (moment) => Marked(moment),
  isoText: (value) => Marked(value),
  toEpochMs: (value) => Marked(value),
  fromEpochMs: (value) => Marked(value),
  parseText: (text) => Marked(text),
};

const MASKED_ROWS: RowSyntax = {
  tieKey: (id) => id,
  nullSafeEqual: (left, right) => Marked(left, right),
  alwaysReading: (value) => Marked(value),
  concatenated: (left, right) => Marked(left, right),
  limit: () => ({ tail: Marked() }),
  lock: { clause: Marked() },
  lookup: (subselect) => ({ join: Marked(subselect), value: Marked() }),
  joinScope: (column, value) => Marked(column, value),
  nestedLoopJoin: false,
  hold: (value) => ({ from: Marked(value), value: Marked() }),
  holdBare: (value) => ({ from: Marked(value), value: Marked() }),
  among: {
    test: Marked,
    texts: Marked,
    needsIndex: false,
    converts: false,
    ordersById: false,
  },
  nullFields: "absent",
  aggregatesGroupTerms: false,
  countsDistinct: false,
  termOfGroup: (term) => Marked(term),
  anyRow: (condition) => Marked(condition),
  aggregateOf: (call, operand, kept) => Marked(call(operand), kept),
};

function Matches(on: readonly RowMatch[]): Sql[] {
  return on.flatMap(({ written, selected }) => [written, selected]);
}

const MASKED_WRITES: WriteSyntax = {
  locksRead: false,
  checksWritten: false,
  transacts: false,
  before: "written",
  assignment: (_alias, _column, value) => Marked(value),
  assignments: (rows, _columns, document, values) => ({
    rows,
    set: Marked(...values(document.value)),
  }),
  update: ({ table, read, on }, { set, where }) =>
    Marked(table, read, ...Matches(on), set, ...where),
  remove: ({ table, read, on }) => Marked(table, read, ...Matches(on)),
  conflict: {
    incoming: () => Marked(),
    merged: (stored, incoming) => Marked(stored, incoming),
    together: (statements) => [Marked(...statements)],
    answered: (inserts) => [Marked(...inserts)],
  },
  insert: ({ table, rows, taken }) =>
    Marked(table, ...rows.flat(), ...Present(taken?.set)),
  answersInserts: false,
  updateRows: ({ table, where }, set) => Marked(table, set, where),
  removeRows: ({ table, where }) => Marked(table, where),
};

const MASKED_SYNTAX: CompilerSyntax = {
  json: MASKED_JSON,
  scalar: MASKED_SCALAR,
  time: MASKED_TIME,
  rows: MASKED_ROWS,
  writes: MASKED_WRITES,
};

/**
 * The MySQL dialect with every expression member masked. Typed against the members' own
 * interfaces, so a member added to the dialect is a compile error here until it is masked too.
 */
export const MASKED: Dialect = {
  ...DIALECTS.mysql,
  sql: { ...DIALECTS.mysql.sql, ...MASKED_SYNTAX },
};
