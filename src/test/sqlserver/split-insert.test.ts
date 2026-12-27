import { expect } from "chai";
import {
  IsDuplicateKeyError,
  ValueProxy,
} from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

const schema = new Schema<{ items: { _id: string; label?: string } }>(
  "sqlserver_split_insert",
  { items: { fields: { label: "string" }, indexes: {} } },
);

/** More than one list of rows takes, with one value the statement computes, so it takes two lists. */
const BATCH = Array.from({ length: 1100 }, (_, index) =>
  index === 0
    ? { _id: "0", label: ValueProxy.constant("a").upcase() }
    : { _id: String(index) },
);

describe("an insert of more rows than one list takes", function () {
  this.timeout(60_000);
  const items = schema.instance().table("items");

  beforeEach(() => items.delete().run());

  it("stores every row", async () => {
    await items.insert(BATCH).run();
    expect(await items.count().run()).to.equal(BATCH.length);
    expect((await items.get("0").run())?.label).to.equal("A");
  });

  it("stores none where a row of the last list is refused", async () => {
    await items.insert({ _id: "1050" }).run();
    const refusal: unknown = await items
      .insert(BATCH)
      .run()
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(IsDuplicateKeyError(refusal), String(refusal)).to.equal(true);
    expect(await items.count().run()).to.equal(1);
    await items.insert({ _id: "after" }).run();
    expect(await items.count().run()).to.equal(2);
  });
});
