import { expect } from "chai";
import type { Schema } from "@antelopejs/interface-database/schema";

import { param, sql } from "../../statement";
import { CompeteFor } from "../../test/compete";
import { Failure, Reset } from "../writes-fixture";
import {
  Native,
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

describe("writes of an external relation that wait for a row another transaction changes", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
  });

  beforeEach(async () => {
    await Reset();
    await Table("w_lines")
      .insert([
        { _id: '["1", "1"]', qty: 4 },
        { _id: '["1", "2"]', qty: 4 },
      ])
      .run();
  });

  after(Reset);

  const WAITING = "%w_lines%";
  const Selected = () => Table("w_lines").filter((row) => row.key("qty").eq(4));
  const SELECTIONS = {
    "a filter": Selected,
    "a filter and a bound": () => Selected().slice(0, 2),
  };
  const CHANGED = sql`UPDATE sales.w_lines SET qty = 5 WHERE line_no = 1`;

  function Lines() {
    return Native(
      sql`SELECT line_no::text AS line, qty::text AS qty FROM sales.w_lines ORDER BY line_no`,
    );
  }

  for (const [selection, Rows] of Object.entries(SELECTIONS)) {
    it(`do not update a row that left ${selection}`, async () => {
      const update = Rows().update({ qty: 6 });
      expect(await CompeteFor(WAITING, CHANGED, update)).to.equal(1);
      expect(await Lines()).to.deep.equal([
        { line: "1", qty: "5" },
        { line: "2", qty: "6" },
      ]);
    });

    it(`do not delete a row that left ${selection}`, async () => {
      const removal = Rows().delete();
      expect(await CompeteFor(WAITING, CHANGED, removal)).to.equal(1);
      expect(await Lines()).to.deep.equal([{ line: "1", qty: "5" }]);
    });
  }
});
