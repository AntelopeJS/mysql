import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";
import type { ValueProxy } from "@antelopejs/interface-database";

import { GetDialect } from "../connection";
import { Compiled } from "./compiled";
import { Counted } from "./plans";

const INSTANCE = "one";

interface Doc {
  _id: string;
  n: number;
}

interface Dated {
  _id: string;
  at: Date;
}

const schema = new Schema<{ rows: Doc; dated: Dated }>("merge_map_stages", {
  rows: { fields: {}, indexes: {} },
  dated: { fields: { at: "date" }, indexes: {} },
});

const Rows = () => schema.instance(INSTANCE).table("rows");

const Dated = () => schema.instance(INSTANCE).table("dated");

const DATES: Dated[] = [
  { _id: "a", at: new Date("2020-02-03T04:05:06.789Z") },
  { _id: "b", at: new Date("1969-12-31T23:59:59.999Z") },
];

/** The date of each row, laid by two `merge`s in a row and read by a nested query. */
const MergedDates = () =>
  Dated().map((row) => {
    const labelled = row.merge({ label: row.key("at") });
    const tagged = labelled.merge({ tag: labelled.key("label") });
    const unlike = Rows()
      .filter((other) => other.key("_id").gt(row.key("_id")))
      .filter((other) => other.key("n").ne(tagged.key("tag")));
    return tagged.merge({ again: unlike.count() });
  });

const Plucked = () => Rows().orderBy("_id").pluck("_id", "n");

const Later = (row: ValueProxy<Doc>) =>
  Rows()
    .filter((other) => other.key("_id").gt(row.key("_id")))
    .orderBy("_id");

const WithTrueList = () =>
  Rows().filter((row) => {
    const listed = row.merge({
      later: Later(row).map((other) => other.key("n")),
    });
    return listed
      .merge({ untrue: listed.key("later").not() })
      .key("untrue")
      .eq(false);
  });

const Others = (row: ValueProxy<Doc>) =>
  Rows()
    .filter((other) => other.key("_id").ne(row.key("_id")))
    .orderBy("_id");

const Listed = (row: ValueProxy<Doc>) =>
  row.merge({ others: Others(row).map((other) => other.key("n")) });

const CountedOthers = (row: ValueProxy<Doc>) =>
  row.merge({ others: Others(row).count() });

const COMPARED = {
  "gt() of a merged answer": {
    merged: () =>
      Rows().map((row) => {
        const next = row.merge({ other: Others(row).nth(0).key("n") });
        return next.merge({ again: next.key("other").gt(row.key("n")) });
      }),
    page: { a: true, b: false },
  },
  "eq() of a merged list": {
    merged: () =>
      Rows().map((row) => {
        const listed = Listed(row);
        return listed.merge({ again: listed.key("others").eq([1]) });
      }),
    page: { b: true, a: false },
  },
  "ne() of a merged count": {
    merged: () =>
      Rows().map((row) => {
        const counted = CountedOthers(row);
        return counted.merge({ again: counted.key("others").ne(row.key("n")) });
      }),
    page: { b: true, a: false },
  },
  "a count of the rows unlike a count merged twice": {
    merged: () =>
      Rows().map((row) => {
        const counted = CountedOthers(row);
        const tagged = counted.merge({ tag: counted.key("others") });
        const unlike = Later(row).filter((other) =>
          other.key("n").ne(tagged.key("tag")),
        );
        return tagged.merge({ again: unlike.count() });
      }),
    page: { a: 1, b: 0 },
  },
  "a count that reads a date merged twice": {
    merged: MergedDates,
    page: { a: 1, b: 0 },
  },
};

const NESTED_BYTES = 100_000_000;

const Sorted = (lists: readonly (readonly unknown[])[]) =>
  lists.map((list) => list.map(String).sort());

function TestComparedPages(): void {
  for (const [name, { merged, page }] of Object.entries(COMPARED)) {
    const sorted = () => merged().orderBy("again", "desc").slice(0, 2);

    it(`sorts a page on ${name}`, async () => {
      const rows = await sorted().run();
      expect(rows.map(({ _id, again }) => [_id, again])).to.deep.equal(
        Object.entries(page),
      );
    });

    it(`takes MariaDB little memory to sort a page on ${name}`, async function () {
      if (GetDialect().id !== "mariadb") {
        this.skip();
      }
      expect(await Counted("Max_memory_used", Compiled(sorted()))).to.be.within(
        1,
        NESTED_BYTES,
      );
    });
  }
}

describe("a map stage that walks a merged object", function () {
  this.timeout(60_000);

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Rows()
      .insert([
        { _id: "a", n: 1 },
        { _id: "b", n: 2 },
      ])
      .run();
    await Dated().insert(DATES).run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("lists the keys of a merged object", async () => {
    const keys = await Plucked()
      .map((row) => row.merge({ m: "x" }).keys())
      .run();
    expect(Sorted(keys)).to.deep.equal([
      ["_id", "m", "n"],
      ["_id", "m", "n"],
    ]);
  });

  it("lists the values of a merged object", async () => {
    const values = await Plucked()
      .map((row) => row.merge({ m: "x" }).values())
      .run();
    expect(Sorted(values)).to.deep.equal([
      ["1", "a", "x"],
      ["2", "b", "x"],
    ]);
  });

  it("lists the keys of two merges chained in one stage", async () => {
    const keys = await Plucked()
      .map((row) => row.merge({ m: "x" }).merge({ o: "y" }).keys())
      .run();
    expect(Sorted(keys)).to.deep.equal([
      ["_id", "m", "n", "o"],
      ["_id", "m", "n", "o"],
    ]);
  });

  it("lists the keys of a merge over the merge of the stage before", async () => {
    const keys = await Plucked()
      .map((row) => row.merge({ 'a"b': "1", n: 0 }))
      .map((row) => row.merge({ n: 9, c: "3" }).keys())
      .run();
    expect(Sorted(keys)).to.deep.equal([
      ["_id", 'a"b', "c", "n"],
      ["_id", 'a"b', "c", "n"],
    ]);
  });

  it("merges the keys of the merge of the stage before into it", async () => {
    const rows = await Plucked()
      .map((row) => row.merge({ m: "x" }))
      .map((row) => row.merge({ k: row.keys() }))
      .run();
    expect(rows.map((row) => ({ ...row, k: [...row.k].sort() }))).to.deep.equal(
      [
        { _id: "a", n: 1, m: "x", k: ["_id", "m", "n"] },
        { _id: "b", n: 2, m: "x", k: ["_id", "m", "n"] },
      ],
    );
  });

  it("merges the keys of a merge over the merge of the stage before into it", async () => {
    const rows = await Plucked()
      .map((row) => row.merge({ m: "x" }))
      .map((row) => row.merge({ k: row.merge({ o: "y" }).keys() }))
      .run();
    expect(Sorted(rows.map((row) => row.k))).to.deep.equal([
      ["_id", "m", "n", "o"],
      ["_id", "m", "n", "o"],
    ]);
  });

  it("lists the keys of the merge of the stage before merged with its own merge", async () => {
    const keys = await Plucked()
      .map((row) => row.merge({ m: "x" }))
      .map((row) => row.merge(row.merge({ c: 1 })).keys())
      .run();
    expect(Sorted(keys)).to.deep.equal([
      ["_id", "c", "m", "n"],
      ["_id", "c", "m", "n"],
    ]);
  });

  it("filters on the not() of a row a nested query merges into each", async () => {
    const last = await Rows()
      .filter((row) => {
        const followed = row.merge({ next: Later(row).nth(0) });
        return followed.merge({ last: followed.key("next").not() }).key("last");
      })
      .run();
    expect(last.map(({ _id }) => _id)).to.deep.equal(["b"]);
  });

  it("takes an empty merged list for true", async () => {
    const kept = await WithTrueList().run();
    expect(kept.map(({ _id }) => _id)).to.have.members(["a", "b"]);
  });

  it("takes MariaDB little memory to filter on the not() of a merged list", async function () {
    if (GetDialect().id !== "mariadb") {
      this.skip();
    }
    expect(
      await Counted("Max_memory_used", Compiled(WithTrueList())),
    ).to.be.within(1, NESTED_BYTES);
  });

  TestComparedPages();

  it("reads a date merged twice to its millisecond", async () => {
    const rows = await MergedDates().run();
    expect(rows.map(({ _id, tag }) => ({ _id, at: tag }))).to.have.deep.members(
      DATES,
    );
  });

  it("filters on the keys of a merged row", async () => {
    const count = await Rows()
      .filter((row) => row.merge({ m: "x" }).keys().count().gt(2))
      .count()
      .run();
    expect(count).to.equal(2);
  });
});
