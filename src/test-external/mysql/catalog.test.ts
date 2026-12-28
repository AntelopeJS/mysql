import { expect } from "chai";
import {
  DescribeRelations,
  ListRelations,
  Profile,
  type RelationSummary,
} from "@antelopejs/interface-database-catalog";

import { sql, stored } from "../../statement";
import { ServerEngine } from "../../test/native-sql";
import { OwnTables } from "../own-table";
import { Native } from "../sales";

const SALES = "sales";

function Named(relations: RelationSummary[], name: string): RelationSummary {
  const found = relations.find((relation) => relation.name === name);
  if (!found) throw new Error(`no relation ${name} was listed`);
  return found;
}

describe("the privileges the catalog of MySQL or MariaDB reports", () => {
  it("keeps apart relations whose names differ only by case", async function () {
    const [server] = await Native(
      sql`SELECT @@lower_case_table_names AS folding`,
    );
    if (Number(server?.folding) !== 0) {
      this.skip();
    }
    const listed = await ListRelations([SALES]);
    expect(Named(listed, "countries")).to.not.have.property("unmappable");
    expect(Named(listed, "COUNTRIES").unmappable).to.match(/cannot SELECT/);
  });
});

describe("the relations MySQL or MariaDB lists", function () {
  this.timeout(60_000);

  const ROWS = 1000;
  const GROUPED = "own_grouped";
  const JOINED = "own_joined";
  const own = OwnTables();
  before(async () => {
    await own.setup();
    await own.make("own_rows", "id INT PRIMARY KEY, part INT", {});
    const rows = Array.from({ length: ROWS }, (_, id) => `(${id}, ${id % 10})`);
    await own.run(
      `INSERT INTO sales.own_rows VALUES ${rows.join()}`,
      `CREATE VIEW sales.${GROUPED} AS SELECT part, COUNT(*) AS rows_in FROM sales.own_rows GROUP BY part`,
      `CREATE VIEW sales.${JOINED} AS SELECT id FROM sales.own_rows UNION ALL SELECT id FROM sales.own_rows`,
    );
  });
  after(async () => {
    await own.run(`DROP VIEW sales.${GROUPED}, sales.${JOINED}`);
    await own.teardown();
  });

  it("estimate a view by the rows it answers, not by those its parts read as well", async () => {
    const listed = await ListRelations([SALES]);
    const grouped = Named(listed, GROUPED);
    expect(grouped.estimate).to.equal("plan");
    expect(grouped.estimatedRows).to.be.within(1, 2 * ROWS);
    expect(Named(listed, JOINED).estimatedRows).to.be.within(ROWS, 4 * ROWS);
  });

  it("leave no statement of an access check open on the server", async () => {
    const open = async () => {
      const [status] = await Native(
        stored("SHOW GLOBAL STATUS LIKE 'Prepared_stmt_count'"),
      );
      return Number(status.Value);
    };
    const relations = await ListRelations([SALES]);
    const before = await open();
    await ListRelations([SALES]);
    await ListRelations([SALES]);
    expect((await open()) - before).to.be.below(relations.length);
  });

  it("describe an ENUM's labels as they were declared", async () => {
    const labels = ["a\\b", "it's", "two\nlines", "a\rb", "a\0b", "\\n", "\\'"];
    const declared = labels.map(
      (label) => `X'${Buffer.from(label).toString("hex")}'`,
    );
    await own.make(
      "own_labels",
      `id INT PRIMARY KEY, label ENUM(${declared.join()})`,
      { label: "string" },
    );
    const [{ columns }] = await DescribeRelations(["sales.own_labels"]);
    const label = columns.find(({ name }) => name === "label");
    expect(label?.enumLabels).to.deep.equal(labels);
  });
});

describe("a system-versioned table of MariaDB", function () {
  this.timeout(60_000);

  const own = OwnTables();
  before(() => own.setup());
  after(() => own.teardown());

  for (const [name, period] of [
    ["versioned", ""],
    [
      "versioned_period",
      ", since TIMESTAMP(6) GENERATED ALWAYS AS ROW START, until TIMESTAMP(6) GENERATED ALWAYS AS ROW END, PERIOD FOR SYSTEM_TIME (since, until)",
    ],
  ]) {
    it(`reads and writes the current rows of ${name} by the key it was given`, async function () {
      if ((await ServerEngine()) !== "MariaDB") {
        this.skip();
      }
      const table = await own.make(
        name,
        `id INT PRIMARY KEY, word VARCHAR(20)${period}`,
        { id: "number", word: "string" },
        "WITH SYSTEM VERSIONING",
      );
      const [described] = await DescribeRelations([`${SALES}.${name}`]);
      expect(described.kind).to.equal("table");
      expect(described.key).to.deep.equal({
        columns: ["id"],
        source: "primary",
      });
      const ids = await table()
        .insert([
          { id: 1, word: "old" },
          { id: 2, word: "gone" },
        ])
        .run();
      expect(ids).to.deep.equal(["1", "2"]);
      await table().get("1").update({ word: "new" }).run();
      await table().get("2").delete().run();
      const rows = await table().run();
      expect(rows.map(({ _id, word }) => [_id, word])).to.deep.equal([
        ["1", "new"],
      ]);
    });
  }
});

describe("the categories of an ENUM column of MySQL or MariaDB", function () {
  this.timeout(60_000);

  const own = OwnTables();
  before(() => own.setup());
  after(() => own.teardown());

  it("count every row, however many labels are in use", async () => {
    const labels = Array.from({ length: 40 }, (_, index) => `label${index}`);
    const frequent = labels.slice(0, 30);
    const uses = labels.flatMap((label) =>
      Array.from(
        { length: frequent.includes(label) ? 6 : 2 },
        () => `('${label}')`,
      ),
    );
    await own.make(
      "many_labels",
      `label ENUM(${labels.map((label) => `'${label}'`).join()}), id INT AUTO_INCREMENT PRIMARY KEY`,
      { label: "string" },
    );
    await own.run(
      `INSERT INTO sales.many_labels (label) VALUES ${uses.join()}`,
    );
    const { columns } = await Profile({
      relation: "sales.many_labels",
      columns: ["label"],
    });
    const [{ categories }] = columns;
    if (categories?.status !== "ok") {
      throw new Error("the categories were not measured");
    }
    const { values, other } = categories.value;
    expect(values).to.have.deep.members(
      frequent.map((value) => ({ value, rows: 6 })),
    );
    expect(other).to.equal(20);
  });
});
