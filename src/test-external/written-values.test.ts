import { expect } from "chai";

import { Quoted } from "../test/native-sql";
import { OwnTables } from "./own-table";

const own = OwnTables();

describe("a value an external table holds whole", function () {
  this.timeout(60_000);
  before(() => own.setup());
  after(() => own.teardown());

  it("keeps every digit of a number written to a decimal column", async () => {
    const amounts = await own.make(
      "v_amounts",
      "id int NOT NULL PRIMARY KEY, amount decimal(30,8)",
      { id: "number", amount: "number" },
    );
    for (const [id, amount] of [
      9007199254740991, 1234567890.123456,
    ].entries()) {
      await amounts().insert({ id, amount }).run();
      const row = amounts().get(String(id));
      expect((await row.run())?.amount).to.equal(amount);
      expect(await row.update({ amount }).run()).to.equal(0);
      const found = await amounts()
        .filter((one) => one.key("amount").eq(amount))
        .count()
        .run();
      expect(found).to.equal(1);
    }
  });
});
