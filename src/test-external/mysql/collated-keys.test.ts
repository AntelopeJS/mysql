import { expect } from "chai";

import { OwnTables } from "../own-table";

const own = OwnTables();

const KEYS = [
  "varchar(30) COLLATE utf8mb4_unicode_ci",
  "varchar(30) COLLATE utf8mb4_general_ci",
  "varchar(30) COLLATE utf8mb4_bin",
  "varchar(30) CHARACTER SET latin1",
  "char(30) COLLATE utf8mb4_unicode_ci",
  "char(30) COLLATE utf8mb4_bin",
];

describe("an insert keyed by a text of its own collation", function () {
  this.timeout(60_000);
  before(() => own.setup());
  after(() => own.teardown());

  for (const [index, type] of KEYS.entries()) {
    it(`answers the key of ${type}, and an upsert finds it`, async () => {
      const rows = await own.make(
        `c_${index}`,
        `code ${type} NOT NULL PRIMARY KEY, v int`,
        { code: "string", v: "number" },
      );
      expect(await rows().insert({ code: "é-1", v: 1 }).run()).to.deep.equal([
        "é-1",
      ]);
      expect(
        await rows()
          .insert({ code: "é-1", v: 2 }, { conflict: "update" })
          .run(),
      ).to.deep.equal(["é-1"]);
      expect((await rows().run()).map((row) => row.v)).to.deep.equal([2]);
      const [ended] = await rows().insert({ code: "end  ", v: 3 }).run();
      expect((await rows().get(ended).run())?.v).to.equal(3);
    });
  }

  it("answers the number the server gives for a 0", async () => {
    const rows = await own.make(
      "c_numbers",
      "id int NOT NULL AUTO_INCREMENT PRIMARY KEY, v int",
      { id: "number", v: "number" },
    );
    expect(await rows().insert({ id: 0, v: 1 }).run()).to.deep.equal(["1"]);
    expect(await rows().insert({ id: 7, v: 2 }).run()).to.deep.equal(["7"]);
    expect(await rows().insert({ v: 3 }).run()).to.deep.equal(["8"]);
  });
});
