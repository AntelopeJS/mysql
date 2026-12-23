import { expect } from "chai";
import type { Schema } from "@antelopejs/interface-database/schema";

import { param, sql } from "../../statement";
import { Failure, Reset } from "../writes-fixture";
import {
  NativeCount,
  RegisterSales,
  type SalesRow as Row,
  type SalesTables,
} from "../sales";

let sales: Schema<SalesTables>;

function Table(tableId: string) {
  return sales.instance().table(tableId);
}

describe("inserting into an external relation of PostgreSQL", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
    await Reset();
  });

  after(Reset);

  it("answers a key the database generates by default, and a list then shows the row under it", async () => {
    const [account] = await Table("w_accounts").insert({ code: "d2" }).run();
    const [sku] = await Table("w_items")
      .insert({ account_id: account, qty: 3 })
      .run();
    expect(sku).to.match(/^[0-9a-f-]{36}$/);
    const listed = await Table("w_items")
      .filter((row) => row.key("account_id").eq(account))
      .run();
    expect(listed.map((row) => row._id)).to.deep.equal([sku]);
  });

  for (const [description, document, named] of [
    ["a value for an identity ALWAYS key", { id: "5", code: "x5" }, "identity"],
    ["a value for an array column", { code: "x7", tags: ["t"] }, "read-only"],
  ] satisfies [string, Row, string][]) {
    it(`refuses ${description}, writing nothing`, async () => {
      const failure = await Failure(async () => {
        await Table("w_accounts").insert(document).run();
      });
      expect(failure.message).to.contain(named);
      expect(
        await NativeCount(
          sql`SELECT COUNT(*) FROM sales.w_accounts WHERE code = ${param(String(document.code))}`,
        ),
      ).to.equal(0);
    });
  }
});

describe("grouping the mapped rows of an external relation", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
    await Reset();
  });

  after(Reset);

  it("keeps apart the spellings of a citext column that a mapped group reads", async () => {
    await Table("w_accounts")
      .insert([
        { code: "c1", email: "Ann@x.io" },
        { code: "c2", email: "ann@x.io" },
      ])
      .run();
    const emails = await Table("w_accounts")
      .filter((row) => row.key("code").match("^c[12]$"))
      .map((row) => ({ email: row.key("email") }))
      .group("email", (_rows, email) => email)
      .run();
    expect(emails).to.have.members(["Ann@x.io", "ann@x.io"]);
  });
});
