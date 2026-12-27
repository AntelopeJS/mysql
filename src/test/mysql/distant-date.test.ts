import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

const schema = new Schema<{ items: { _id: string; at: Date } }>(
  "distant_date",
  { items: { fields: { at: "date" }, indexes: {} } },
);

const FAR = new Date(8.64e15);

describe("a date outside the years the server holds", function () {
  this.timeout(60_000);
  const items = schema.instance().table("items");

  before(() =>
    items.insert({ _id: "a", at: new Date("2024-01-01T00:00:00Z") }).run(),
  );

  it("is refused in a condition, which would find no row, and all of them negated", async () => {
    const refused: (() => PromiseLike<object | number>)[] = [
      () => items.filter((row) => row.key("at").lt(FAR)).run(),
      () =>
        items
          .filter((row) => row.key("at").lt(FAR).not())
          .delete()
          .run(),
      () => items.insert({ _id: "b", at: FAR }).run(),
    ];
    for (const run of refused) {
      const refusal: unknown = await Promise.resolve()
        .then(run)
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(String(refusal)).to.contain("outside the years 0 to 9999");
    }
    expect(await items.count().run()).to.equal(1);
  });

  it("is told from the last millisecond the server holds", async () => {
    const last = new Date("9999-12-31T23:59:59.999Z");
    const kept = await items.filter((row) => row.key("at").lt(last)).run();
    expect(kept.map((row) => row._id)).to.deep.equal(["a"]);
  });
});
