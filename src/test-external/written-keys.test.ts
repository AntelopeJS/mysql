import { expect } from "chai";

import { OnSqlServer, PerFamily } from "../test/native-sql";
import { OwnTables } from "./own-table";

const own = OwnTables();

const UPDATE = { conflict: "update" } as const;

describe("the key an external insert answers", function () {
  this.timeout(60_000);
  before(() => own.setup());
  after(() => own.teardown());

  it("is the one the column holds, where it rounds the value it is given", async () => {
    const at = PerFamily({
      mysql: "datetime",
      postgres: "timestamp(0)",
      sqlite: "datetime",
      sqlserver: "datetime2(0)",
    });
    const dates = await own.make(
      "k_dates",
      `at ${at} NOT NULL PRIMARY KEY, v int`,
      { at: "date", v: "number" },
    );
    const written = new Date("2026-01-01T10:00:00.600Z");
    const [id] = await dates().insert({ at: written, v: 1 }).run();
    expect((await dates().get(id).run())?.v).to.equal(1);
    expect(
      await dates().insert({ at: written, v: 2 }, UPDATE).run(),
    ).to.deep.equal([id]);
    expect((await dates().run()).map((row) => row.v)).to.deep.equal([2]);

    const amounts = await own.make(
      "k_amounts",
      "d decimal(10,2) NOT NULL PRIMARY KEY, v int",
      { d: "string", v: "number" },
    );
    const [amount] = await amounts().insert({ d: "1.256", v: 1 }).run();
    expect((await amounts().get(amount).run())?.v).to.equal(1);
    expect(
      await amounts().insert({ d: "1.256", v: 2 }, UPDATE).run(),
    ).to.deep.equal([amount]);
    expect((await amounts().run()).map((row) => row.v)).to.deep.equal([2]);
  });
});
