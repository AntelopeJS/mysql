import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { OnPostgres } from "./native-sql";

interface Doc {
  _id: string;
  kind: "mean" | "remainder";
  n: number;
}

const schema = new Schema<{ items: Doc }>("far_numbers", {
  items: { fields: { kind: "string", n: "number" }, indexes: {} },
});
const Items = () => schema.instance("one").table("items");

/** Numbers whose squares no double holds, though their sum is one. */
const MEANS = [1e300, 2e300, -1e300, 2e300];
const MEAN = 1e300;

/** Whole numbers past 2^63. PostgreSQL reads one past 2^53 by its shortest digits, which are not all those of 2^100. */
const DIVIDENDS = [1e19, 1e21, -1e22, ...(OnPostgres() ? [] : [2 ** 100])];
const DIVISORS = [7, -1000003, 1e10];

describe("arithmetic on numbers far from 0", function () {
  this.timeout(60_000);
  const Of = (kind: Doc["kind"]) =>
    Items().filter((row) => row.key("kind").eq(kind));

  before(async () => {
    await schema.createInstance("one").run();
    await Items()
      .insert([
        ...MEANS.map((n, at): Doc => ({ _id: `m${at}`, kind: "mean", n })),
        ...DIVIDENDS.map((n, at): Doc => ({
          _id: `r${at}`,
          kind: "remainder",
          n,
        })),
      ])
      .run();
  });

  after(() => schema.destroyInstance("one").run());

  it("averages numbers past 1e154, over a stream and in a group", async () => {
    expect(await Of("mean").avg("n").run()).to.equal(MEAN);
    const groups = await Of("mean")
      .group("kind", (rows) => ({
        mean: rows.avg("n"),
        some: rows.filter((row) => row.key("n").gt(1.5e300)).avg("n"),
      }))
      .run();
    expect(groups).to.deep.equal([{ mean: MEAN, some: 2e300 }]);
  });

  it("averages nothing to null", async () => {
    const none = Items().filter((row) => row.key("n").eq(0.5));
    expect(await none.avg("n").run()).to.equal(null);
  });

  for (const divisor of DIVISORS) {
    it(`takes the remainder by ${divisor} of whole numbers past 2^63`, async () => {
      const rows = await Of("remainder")
        .orderBy("_id")
        .map((row) => ({ left: row.key("n").mod(divisor) }))
        .run();
      expect(rows.map(({ left }) => left + 0)).to.deep.equal(
        DIVIDENDS.map((n) => (n % divisor) + 0),
      );
    });
  }
});
