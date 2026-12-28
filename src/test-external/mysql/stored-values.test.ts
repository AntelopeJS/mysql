import { expect } from "chai";
import { SampleRows } from "@antelopejs/interface-database-catalog";

import { GetDialect } from "../../connection";
import { OwnTables } from "../own-table";
import { WriteFailure } from "../writes-fixture";

const own = OwnTables();

describe("a value a column of MySQL or MariaDB holds or refuses", function () {
  this.timeout(60_000);
  before(() => own.setup());
  after(() => own.teardown());

  it("is written back past 2038 where the server holds a TIMESTAMP there", async function () {
    if (GetDialect().id !== "mariadb") {
      this.skip();
    }
    const moments = await own.make(
      "m_moments",
      "id int NOT NULL PRIMARY KEY, at TIMESTAMP NULL, label varchar(10)",
      { id: "number", at: "date", label: "string" },
    );
    await own.run(
      "INSERT INTO sales.m_moments VALUES (1, '2050-01-01 00:00:00', 'a')",
    );
    const row = await moments().get("1").run();
    expect(
      await moments()
        .get("1")
        .update({ ...row, label: "b" })
        .run(),
    ).to.equal(1);
    expect(await moments().get("1").run()).to.deep.equal({
      ...row,
      label: "b",
    });
    const failure = await WriteFailure(async () => {
      await moments()
        .insert({ id: 2, at: new Date("2106-02-08T00:00:00Z") })
        .run();
    });
    expect(failure.fields).to.deep.equal(["at"]);
  });

  it("names the field whose character set does not hold a text", async () => {
    const names = await own.make(
      "m_names",
      "id int NOT NULL PRIMARY KEY, name text CHARACTER SET latin2",
      { id: "number", name: "string" },
    );
    const failure = await WriteFailure(async () => {
      await names().insert({ id: 1, name: "日本" }).run();
    });
    expect(failure.kind).to.equal("invalid");
    expect(failure.fields).to.deep.equal(["name"]);
  });

  it("is measured in the bytes of its column's character set", async () => {
    const texts = await own.make(
      "m_texts",
      "id int NOT NULL PRIMARY KEY, latin tinytext CHARACTER SET latin1, cyrillic tinytext CHARACTER SET cp1251, wide tinytext CHARACTER SET utf8mb4",
      { id: "number", latin: "string", cyrillic: "string", wide: "string" },
    );
    const held = {
      id: 1,
      latin: "é".repeat(255),
      cyrillic: "ж".repeat(255),
      wide: "é".repeat(127),
    };
    await texts().insert(held).run();
    expect(await texts().get("1").run()).to.include(held);
    for (const [field, text] of [
      ["latin", "é".repeat(256)],
      ["cyrillic", "ж".repeat(256)],
      ["wide", "é".repeat(128)],
    ]) {
      const failure = await WriteFailure(async () => {
        await texts()
          .insert({ id: 2, [field]: text })
          .run();
      });
      expect(failure.kind, field).to.equal("invalid");
      expect(failure.fields, field).to.deep.equal([field]);
    }
  });

  it("is refused under the name of its own column, whatever the text and the name hold", async () => {
    const odd = "it's";
    const named = await own.make(
      "m_named",
      `id int NOT NULL PRIMARY KEY, tm time, \`${odd}\` varchar(5) NOT NULL DEFAULT '', CONSTRAINT \`m's\` CHECK (id < 100)`,
      { id: "number", tm: "string", [odd]: "string" },
    );
    const Refused = (document: Record<string, string | number | null>) =>
      WriteFailure(async () => {
        await named().insert(document).run();
      });
    expect(
      (await Refused({ id: 1, tm: "x' for column 'other' at row 1" })).fields,
    ).to.deep.equal(["tm"]);
    expect((await Refused({ id: 1, [odd]: null })).fields).to.deep.equal([odd]);
    expect((await Refused({ id: 100 })).constraint).to.equal("m's");
  });

  it("is sampled by its length where it is a vector", async function () {
    if (GetDialect().id !== "mariadb") {
      this.skip();
    }
    await own.make(
      "m_vectors",
      "id int NOT NULL PRIMARY KEY, place VECTOR(2) NOT NULL",
      { id: "number" },
    );
    await own.run(
      "INSERT INTO sales.m_vectors VALUES (1, VEC_FromText('[1, 2]'))",
    );
    const sample = await SampleRows({
      relation: "sales.m_vectors",
      columns: ["place"],
      limit: 5,
    });
    expect(sample.rows).to.deep.equal([[{ bytes: 8 }]]);
  });
});
