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
