import { expect } from "chai";
import {
  ListRelations,
  Profile,
  type RelationSummary,
} from "@antelopejs/interface-database-catalog";

import { sql } from "../../statement";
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
