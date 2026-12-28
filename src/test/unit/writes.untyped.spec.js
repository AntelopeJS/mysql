import { expect } from "chai";

import { Root, Written, WrittenStatements } from "./pipeline-fixture";

describe("An insert from an untyped caller", () => {
  it("refuses a conflict mode it does not know, naming the ones it does", () => {
    expect(() =>
      Written(Root().insert({ _id: "a" }, { conflict: "merge" })),
    ).to.throw(/conflict mode of update or replace/);
  });

  it("updates a row alone where its document reads the written table, after the rows before it", () => {
    const [, ...updates] = WrittenStatements(
      Written(
        Root().insert(
          [
            { _id: "a", age: 1 },
            { _id: "b", age: 2 },
            { _id: "c", age: Root().get("a").key("age") },
            { _id: "d", age: 4 },
          ],
          { conflict: "update" },
        ),
      ),
      ["a", "b", "c", "d"],
    );
    expect(updates.map(({ sql }) => sql.includes("ORDER BY"))).to.deep.equal([
      true,
      false,
      false,
    ]);
  });
});
