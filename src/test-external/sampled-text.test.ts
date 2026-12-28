import { expect } from "chai";
import { SampleRows } from "@antelopejs/interface-database-catalog";

import { PerFamily } from "../test/native-sql";
import { OwnTables } from "./own-table";

describe("a sample of text beyond the basic plane", function () {
  this.timeout(60_000);

  const own = OwnTables();
  before(() => own.setup());
  after(() => own.teardown());

  it("is cut at 200 characters, however many units each takes in JavaScript", async () => {
    const notes = await own.make(
      "emoji_notes",
      PerFamily({
        mysql: "id INT PRIMARY KEY, note TEXT",
        postgres: "id int PRIMARY KEY, note text",
        sqlite: "id INTEGER PRIMARY KEY, note TEXT",
        sqlserver: "id int PRIMARY KEY, note nvarchar(max)",
      }),
      { id: "number", note: "string" },
      PerFamily({
        mysql: "CHARACTER SET utf8mb4",
        postgres: "",
        sqlite: "",
        sqlserver: "",
      }),
    );
    for (const [id, length] of [150, 200, 201].entries()) {
      await notes()
        .insert({ id, note: "😀".repeat(length) })
        .run();
    }
    const { rows } = await SampleRows({
      relation: "sales.emoji_notes",
      limit: 3,
    });
    expect(rows.map(([, note]) => note)).to.have.deep.members([
      { text: "😀".repeat(150), truncated: false },
      { text: "😀".repeat(200), truncated: false },
      { text: "😀".repeat(200), truncated: true },
    ]);
  });
});
