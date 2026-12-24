import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { WaitForIndexes } from "../implementations/database/schema";

interface Tag {
  _id: string;
  label?: string;
  rank?: number;
  open?: boolean;
}

interface Note {
  _id: string;
  label?: string;
  rank?: number;
  open?: boolean;
}

const SCHEMA_ID = "lookup_unindexed";
const INSTANCE = "one";
const OTHER_INSTANCE = "two";
const SHARED = "x".repeat(500);
const FIELDS = { label: "string", rank: "number", open: "boolean" } as const;

const schema = new Schema<{ tags: Tag; notes: Note }>(SCHEMA_ID, {
  tags: { fields: FIELDS, indexes: {} },
  notes: { fields: FIELDS, indexes: {} },
});

/** Labels an engine could take for one another: by case, by a space at the end, or by a long start they share. */
const LABELS = [
  "short",
  "short ",
  "SHORT",
  "",
  " ",
  "été",
  "ete",
  "y".repeat(399),
  "y".repeat(400),
  "y".repeat(401),
  SHARED,
  `${SHARED}1`,
  `${SHARED}2`,
  `${SHARED}2 `,
  "z".repeat(9000),
];

const RANKS = [0, 1, 1.5, -2, 3_000_000_000];

const TAGS: Tag[] = [
  ...LABELS.map((label, n) => ({ _id: `label-${n}`, label })),
  ...RANKS.map((rank, n) => ({ _id: `rank-${n}`, rank })),
  { _id: "open", open: true },
  { _id: "bare" },
];

/** Two rows of one key, the first of them left out of the rows a rank keeps. */
const TWINS: Tag[] = [
  { _id: "twin-a", label: "twin", rank: 10 },
  { _id: "twin-b", label: "twin", rank: 20 },
];

const NOTES: Note[] = [
  ...LABELS.map((label, n) => ({ _id: `label-${n}`, label })),
  ...RANKS.map((rank, n) => ({ _id: `rank-${n}`, rank })),
  { _id: "open", open: true },
  { _id: "shut", open: false },
  { _id: "bare" },
  { _id: "unknown", label: `${SHARED}3`, rank: 2 },
  { _id: "twin", label: "twin", rank: 0 },
];

function Tags() {
  return schema.instance(INSTANCE).table("tags");
}

function Notes() {
  return schema.instance(INSTANCE).table("notes");
}

/** The id of the row each note finds by one of its fields. */
async function Found(field: "label" | "rank" | "open", tags = Tags()) {
  const notes = await Notes()
    .lookup(tags, field, field)
    .map((note) => ({
      note: note.key("_id"),
      tag: note.key(field).key("_id").default(null),
    }))
    .run();
  return Object.fromEntries(notes.map(({ note, tag }) => [note, tag]));
}

/** The tag of a field's value alone, as this process compares it. */
function Expected(field: "label" | "rank" | "open") {
  return Object.fromEntries(
    NOTES.map((note) => [
      note._id,
      TAGS.find(
        (tag) => note[field] !== undefined && tag[field] === note[field],
      )?._id ?? null,
    ]),
  );
}

describe("a lookup of one row by a key no index holds", function () {
  this.timeout(60_000);

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await schema.createInstance(INSTANCE).run();
    await schema.createInstance(OTHER_INSTANCE).run();
    await schema
      .instance(OTHER_INSTANCE)
      .table("tags")
      .insert([{ _id: "a-other", label: `${SHARED}3`, open: false }])
      .run();
    await Tags()
      .insert([...TAGS, ...TWINS].reverse())
      .run();
    await Notes().insert(NOTES).run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
    await schema.destroyInstance(OTHER_INSTANCE).run();
  });

  it("finds a text by every character of it, and nothing for an absent or an unknown one", async () => {
    const { twin, ...found } = await Found("label");
    const { twin: _, ...expected } = Expected("label");
    expect(found).to.deep.equal(expected);
    expect(twin).to.be.oneOf(["twin-a", "twin-b"]);
  });

  it("finds a number and a boolean", async () => {
    expect(await Found("rank")).to.deep.equal(Expected("rank"));
    expect(await Found("open")).to.deep.equal(Expected("open"));
  });

  it("finds a row only among those the looked-up query keeps", async () => {
    const kept = Tags().filter((tag) => tag.key("rank").gt(10));
    const found = await Found("label", kept);
    expect(found.twin).to.equal("twin-b");
    expect(found["label-0"]).to.equal(null);
  });

  it("finds the rows of a page, by two keys of one statement", async () => {
    const page = await Notes()
      .orderBy("_id", "desc")
      .slice(0, 4)
      .lookup(Tags(), "label", "label")
      .lookup(Tags(), "rank", "rank")
      .run();
    expect(
      page.map(({ _id, label, rank }) => ({
        _id,
        label: label?._id ?? null,
        rank: rank?._id ?? null,
      })),
    ).to.deep.equal([
      { _id: "unknown", label: null, rank: null },
      { _id: "twin", label: page[1].label?._id, rank: "rank-0" },
      { _id: "shut", label: null, rank: null },
      { _id: "rank-4", label: null, rank: "rank-4" },
    ]);
  });
});
