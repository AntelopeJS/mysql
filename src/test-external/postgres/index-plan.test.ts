import { expect } from "chai";
import type { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../../statement";
import { Compiled } from "../../test/compiled";
import { PlanNodes } from "../../test/plans";
import { NativeWrite, RegisterSales, type SalesTables } from "../sales";
import { Reset } from "../writes-fixture";

let sales: Schema<SalesTables>;

function Table(tableId: string) {
  return sales.instance().table(tableId);
}

describe("the indexes PostgreSQL reads an external relation through", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
    await Reset();
  });

  after(Reset);

  it("answers the rows whose text column a list names", async () => {
    await NativeWrite(
      sql`INSERT INTO sales.w_accounts (code, tags) VALUES ('a', NULL), ('b', NULL), ('c', ARRAY['b', 'z'])`,
    );
    const [account] = await Table("w_accounts")
      .filter((row) => row.key("code").eq("c"))
      .lookup(Table("w_accounts").pluck("code"), "tags", "code")
      .run();
    expect(account.tags).to.deep.equal([{ code: "b" }]);
  });

  it("finds the rows a list names through the index over a text column", async () => {
    const nodes = await PlanNodes(
      Compiled(
        Table("accounts").slice(0, 3).lookup(Table("accounts"), "tags", "name"),
      ),
    );
    expect(nodes.map((node) => node["Index Name"])).to.include("accounts_name");
  });

  for (const extremum of ["min", "max"] as const) {
    it(`reads the ${extremum} of a decimal column through its index, not by scanning every row`, async () => {
      const nodes = await PlanNodes(
        Compiled(Table("accounts")[extremum]("revenue")),
      );
      expect(nodes.map((node) => node["Node Type"])).to.include("Limit");
    });
  }
});
