import { expect } from "chai";
import { IsDuplicateKeyError } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

interface Item {
  _id: string;
  code?: string | null;
  text?: string | null;
  count?: number | null;
  isOpen?: boolean | null;
  at?: Date | null;
  data?: unknown;
  kept?: number | { deep: string[] } | null;
  note?: string;
}

const schema = new Schema<{ items: Item }>("upsert_taken_keys", {
  items: {
    fields: {
      code: "string",
      text: "string",
      count: "number",
      isOpen: "boolean",
      at: "date",
      data: "any",
    },
    indexes: { code: { unique: true } },
  },
});
const items = () => schema.instance().table("items");

/** A text longer than the `VARCHAR` a bound value is read as where nothing gives it a type. */
const LONG = "é".repeat(70_000);
const AT = new Date("1969-12-31T23:59:59.123Z");

describe("an upsert of several documents whose keys are taken", function () {
  this.timeout(60_000);

  beforeEach(() => items().delete().run());

  it("merges into each row what its own document writes, and nothing another one does", async () => {
    const stored = { text: "old", count: 1, isOpen: true, data: [1], kept: 1 };
    await items()
      .insert(["a", "b", "c", "d"].map((_id) => ({ _id, ...stored })))
      .run();
    await items()
      .insert(
        [
          { _id: "d", text: null, data: null, kept: null },
          {
            _id: "a",
            text: LONG,
            count: -1e300,
            note: "null",
            kept: { deep: [] },
          },
          { _id: "new", text: "added" },
          { _id: "c", count: 2 ** 63, isOpen: false, at: AT },
          { _id: "b", data: { price: 0.30000000000000004, "k\"'": "1" } },
        ],
        { conflict: "update" },
      )
      .run();
    const rows = await items().orderBy("_id").run();
    const price = { price: 0.30000000000000004, "k\"'": "1" };
    const noted = { note: "null", kept: { deep: [] } };
    expect(rows).to.deep.equal([
      { ...stored, _id: "a", text: LONG, count: -1e300, ...noted },
      { ...stored, _id: "b", data: price },
      { ...stored, _id: "c", count: 2 ** 63, isOpen: false, at: AT },
      { _id: "d", count: 1, isOpen: true, kept: null },
      { _id: "new", text: "added" },
    ]);
  });

  it("changes the rows in the order given, so a document can take a unique value an earlier one gives up", async () => {
    const before = [
      { _id: "a", code: "1" },
      { _id: "b", code: "2" },
      { _id: "c", code: "3" },
    ];
    await items().insert(before).run();
    const refusal = await items()
      .insert(
        [
          { _id: "a", code: "2" },
          { _id: "b", code: "4", text: "second" },
        ],
        { conflict: "update" },
      )
      .run()
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(IsDuplicateKeyError(refusal), String(refusal)).to.equal(true);
    expect(await items().orderBy("_id").run()).to.deep.equal(before);

    await items()
      .insert(
        [
          { _id: "c", code: "4", text: "first" },
          { _id: "b", code: "3" },
          { _id: "a", code: "2" },
        ],
        { conflict: "update" },
      )
      .run();
    expect(
      await items()
        .orderBy("_id")
        .map((row) => row.key("code"))
        .run(),
    ).to.deep.equal(["2", "3", "4"]);
  });

  it("keeps that order among many rows of uneven length", async () => {
    const count = 200;
    const places = Array.from({ length: count }, (_, at) => (at * 77) % count);
    await items()
      .insert(places.map((_, at) => ({ _id: `k${at}`, code: `c${at}` })))
      .run();
    const documents = places.map((place, at) => ({
      _id: `k${place}`,
      code: at === 0 ? "free" : `c${places[at - 1]}`,
      text: "x".repeat(at % 10 === 0 ? 3000 : (at * 37) % 300),
    }));
    await items().insert(documents, { conflict: "update" }).run();
    const stored = await items().run();
    expect(new Map(stored.map(({ _id, code }) => [_id, code]))).to.deep.equal(
      new Map(documents.map(({ _id, code }) => [_id, code])),
    );
  });
});
