import { expect } from "chai";
import {
  ListRelations,
  type RelationSummary,
} from "@antelopejs/interface-database-catalog";

import { sql } from "../../statement";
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
