import { expect } from "chai";
import type { Query, Stream } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

const SCHEMA_ID = "group_distinct";
const INSTANCE = "one";

interface Item {
  _id: string;
  kind: string;
  note?: string | null;
  score?: number;
}

const schema = new Schema<{ items: Item }>(SCHEMA_ID, {
  items: { fields: { kind: "string", score: "number" }, indexes: {} },
});

function Items() {
  return schema.instance(INSTANCE).table("items");
}

/**
 * Kind `a` holds an undeclared `note` that is a JSON null, one that is absent twice, and the string
 * `x` twice. Kind `b` holds only absent notes, kind `c` only JSON nulls. Two scores of kind `a` have
 * one square, and one is absent; kind `b` holds no score, kind `c` one score twice.
 */
const ITEM_ROWS: Item[] = [
  { _id: "a1", kind: "a", note: null, score: 2 },
  { _id: "a2", kind: "a", score: -2 },
  { _id: "a3", kind: "a", score: 2 },
  { _id: "a4", kind: "a", note: "x" },
  { _id: "a5", kind: "a", note: "x", score: 3 },
  { _id: "b1", kind: "b" },
  { _id: "b2", kind: "b" },
  { _id: "c1", kind: "c", note: null, score: 5 },
  { _id: "c2", kind: "c", note: null, score: 5 },
];

const KINDS = ["a", "b", "c"];

type Note = Item["note"];

/** Orders notes by their text, `null` as `"null"`, which a result is sorted by to compare. */
function ByText(left: Note, right: Note): number {
  return String(left).localeCompare(String(right));
}

async function TopLevelNotes(kind: string): Promise<Note[]> {
  const notes = await Items()
    .filter((item) => item.key("kind").eq(kind))
    .distinct("note")
    .run();
  return [...notes].sort(ByText);
}

/** A group's dedup keeps an absent `note` and a JSON null apart, as a dedup at the top does. */
async function GroupDistinctKeepsAbsentApartFromNull(): Promise<void> {
  const read = await Items()
    .group("kind", (stream, kind) => ({ kind, notes: stream.distinct("note") }))
    .run();
  const grouped = read
    .map((row) => ({ kind: row.kind, notes: [...row.notes].sort(ByText) }))
    .sort((left, right) => ByText(left.kind, right.kind));
  const top = await Promise.all(
    KINDS.map(async (kind) => ({ kind, notes: await TopLevelNotes(kind) })),
  );
  expect(top).to.deep.equal([
    { kind: "a", notes: [null, null, "x"] },
    { kind: "b", notes: [null] },
    { kind: "c", notes: [null] },
  ]);
  expect(grouped).to.deep.equal(top);
}

type Rows = Stream<Item>;

function Squares(rows: Rows) {
  return rows.distinct("score").map((score) => score.mul(score.default(0)));
}

/** What each chain answers for the kinds `a`, `b` and `c`, in that order. */
const CHAINS = {
  "counts an absent number": {
    read: (rows: Rows) => rows.distinct("score").count(),
    expected: [4, 1, 1],
  },
  "counts an absent field apart from a JSON null": {
    read: (rows: Rows) => rows.distinct("note").count(),
    expected: [3, 1, 1],
  },
  "counts an absent field of the rows a filter keeps alone": {
    read: (rows: Rows) =>
      rows
        .filter((row) => row.key("score").gt(0))
        .distinct("score")
        .count(),
    expected: [2, 0, 1],
  },
  "sums what a map answers for each value": {
    read: (rows: Rows) => Squares(rows).sum(),
    expected: [17, 0, 25],
  },
  "averages what a map answers for each value": {
    read: (rows: Rows) => Squares(rows).avg(),
    expected: [17 / 3, null, 25],
  },
  "counts what a map answers for each value": {
    read: (rows: Rows) => Squares(rows).count(),
    expected: [4, 1, 1],
  },
  "counts a map that reads no value, over a text": {
    read: (rows: Rows) =>
      rows
        .distinct("note")
        .map(() => 1)
        .sum(),
    expected: [3, 1, 1],
  },
  "dedups again what a map answers": {
    read: (rows: Rows) =>
      rows
        .distinct("score")
        .map((score) => ({ square: score.mul(score.default(0)) }))
        .distinct("square")
        .count(),
    expected: [3, 1, 1],
  },
} as const;

/** The chain inside a group beside another fold, which a select around the group's reads too. */
async function GroupedByKind(
  read: (rows: Rows) => Query<number | null> | Query<number>,
): Promise<unknown[]> {
  const groups = await Items()
    .group("kind", (rows, kind) => ({
      kind,
      rows: rows.count(),
      value: read(rows),
    }))
    .orderBy("kind")
    .run();
  expect(groups.map(({ kind, rows }) => [kind, rows])).to.deep.equal([
    ["a", 5],
    ["b", 2],
    ["c", 2],
  ]);
  return groups.map(({ value }) => value);
}

/** Each kind beside its own and another's name, read by a query nested in the group's mapper. */
async function ReadsTheKeyAndANestedQuery(): Promise<void> {
  const groups = await Items()
    .group("kind", (rows, kind) => ({
      kinds: rows.distinct("note").map(() => kind),
      nested: Items()
        .filter((other) => other.key("_id").eq("c1"))
        .map((other) =>
          rows
            .distinct("score")
            .map((score) => score.default(0).add(other.key("score")))
            .sum(),
        ),
    }))
    .run();
  const sorted = [...groups].sort((a, b) => ByText(a.kinds[0], b.kinds[0]));
  expect(sorted).to.deep.equal([
    { kinds: ["a", "a", "a"], nested: [23] },
    { kinds: ["b"], nested: [5] },
    { kinds: ["c"], nested: [10] },
  ]);
}

describe("a dedup inside a group", function () {
  this.timeout(30_000);

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Items().insert(ITEM_ROWS).run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it(
    "keeps an absent field apart from a JSON null, as a dedup at the top does",
    GroupDistinctKeepsAbsentApartFromNull,
  );

  for (const [name, { read, expected }] of Object.entries(CHAINS)) {
    it(`${name}, as the chain outside a group does`, async () => {
      const outside = await Promise.all(
        KINDS.map((kind) =>
          read(Items().filter((item) => item.key("kind").eq(kind))).run(),
        ),
      );

      expect(await GroupedByKind(read)).to.deep.equal(expected);
      expect(outside).to.deep.equal(expected);
    });
  }

  it(
    "maps each value beside the group's key and a nested query's row",
    ReadsTheKeyAndANestedQuery,
  );
});
