import { expect } from "chai";

import { sql } from "../../statement";
import { OwnTables } from "../own-table";
import { Native } from "../sales";

const own = OwnTables();

describe("a value another program stored in a SQLite file", function () {
  this.timeout(60_000);
  before(() => own.setup());
  after(() => own.teardown());

  it("keeps its form when the row is written back as it was read", async () => {
    const moments = await own.make(
      "s_moments",
      "id INTEGER PRIMARY KEY, at DATETIME, doc JSON, flag BOOLEAN",
      { id: "number", at: "date", doc: "object", flag: "boolean" },
    );
    await own.run(
      `INSERT INTO sales.s_moments VALUES (1, 1700000000, '{"b": 1, "a": 2}', 1), (2, 1700000000123, '[1]', 0), (3, 1700000000.123, NULL, NULL), (4, '2023-11-14 22:13:20', '"x"', 1)`,
    );
    const stored = () =>
      Native(
        sql`SELECT id, typeof(at) AS kind, at, doc, flag FROM sales.s_moments ORDER BY id`,
      );
    const before = await stored();
    for (const row of await moments().orderBy("id").run()) {
      const { _id, ...rest } = row;
      expect(await moments().get(String(_id)).update(rest).run()).to.equal(0);
    }
    expect(await stored()).to.deep.equal(before);
    const at = new Date("2026-01-01T00:00:00.000Z");
    expect(await moments().get("1").update({ at }).run()).to.equal(1);
    expect((await moments().get("1").run())?.at).to.deep.equal(at);
  });

  it("is read as text where bytes stand in a text column", async () => {
    const notes = await own.make(
      "s_notes",
      "id INTEGER PRIMARY KEY, note TEXT",
      { id: "number", note: "string" },
    );
    await own.run(
      "INSERT INTO sales.s_notes VALUES (1, 'ok'), (2, x'68656C6C6F')",
    );
    const rows = await notes().orderBy("id").run();
    expect(rows.map((row) => row.note)).to.deep.equal(["ok", "hello"]);
  });

  it("is false where JSON holds a zero, however it is spelled", async () => {
    const docs = await own.make(
      "s_docs",
      "id INTEGER PRIMARY KEY, doc JSON_TEXT",
      {
        id: "number",
        doc: "object",
      },
    );
    const falsy = ["0", "-0", "0.00", "0e5", "false", "null", '""'];
    const truthy = ["1", "0.5", "true", '"0"', '"false"', "[]", "{}"];
    const spelled = [...falsy, ...truthy];
    await own.run(
      `INSERT INTO sales.s_docs VALUES ${spelled.map((value, id) => `(${id}, '${value}')`).join(", ")}`,
    );
    const rows = await docs()
      .orderBy("id")
      .map((row) => row.key("doc").and(true))
      .run();
    expect(rows).to.deep.equal(spelled.map((_, at) => at >= falsy.length));
  });

  it("is the year it spells, before the year 100 too", async () => {
    const days = await own.make(
      "s_days",
      "id INTEGER PRIMARY KEY, at DATETIME",
      { id: "number", at: "date" },
    );
    await own.run(
      "INSERT INTO sales.s_days VALUES (1, '0001-01-01 00:00:00'), (2, '0099-05-05 01:00')",
    );
    const rows = await days().orderBy("id").run();
    expect(rows.map((row) => row.at)).to.deep.equal([
      new Date("0001-01-01T00:00:00.000Z"),
      new Date("0099-05-05T01:00:00.000Z"),
    ]);
  });
});
