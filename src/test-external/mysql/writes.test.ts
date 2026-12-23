import { expect } from "chai";
import type { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../../statement";
import { Failure, Reset, WriteFailure } from "../writes-fixture";
import { NativeCount, RegisterSales, type SalesTables } from "../sales";

let sales: Schema<SalesTables>;

function Table(tableId: string) {
  return sales.instance().table(tableId);
}

describe("inserting into an external relation of MySQL or MariaDB", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
    await Reset();
  });

  after(Reset);

  it("writes an explicit value into an AUTO_INCREMENT key, which MySQL accepts", async () => {
    expect(
      await Table("w_accounts").insert({ id: "500", code: "d5" }).run(),
    ).to.deep.equal(["500"]);
  });

  it("refuses to leave out a key only a DEFAULT expression fills, since no insert answers it back", async () => {
    const failure = await Failure(async () => {
      await Table("w_items").insert({ qty: 3 }).run();
    });
    expect(failure.message).to.contain("`sku`");
    expect(await NativeCount(sql`SELECT COUNT(*) FROM sales.w_items`)).to.equal(
      0,
    );
  });

  it("refuses a value for a SET column, writing nothing", async () => {
    const failure = await Failure(async () => {
      await Table("w_accounts").insert({ code: "x7", perms: "r" }).run();
    });
    expect(failure.message).to.contain("read-only");
    expect(
      await NativeCount(
        sql`SELECT COUNT(*) FROM sales.w_accounts WHERE code = 'x7'`,
      ),
    ).to.equal(0);
  });

  it("refuses a year before 1000 for a DATETIME column before writing, naming the field", async () => {
    const failure = await WriteFailure(async () => {
      await Table("w_accounts")
        .insert({ code: "v3", seen: new Date("0999-12-31") })
        .run();
    });
    expect(failure.kind).to.equal("invalid");
    expect(failure.fields).to.deep.equal(["seen"]);
  });

  it("upserts on the key only: a clash on another unique index still fails", async () => {
    const [first] = await Table("w_accounts").insert({ code: "u1" }).run();
    await Table("w_accounts").insert({ code: "u2" }).run();
    const failure = await WriteFailure(async () => {
      await Table("w_accounts")
        .insert({ _id: first, code: "u2" }, { conflict: "update" })
        .run();
    });
    expect(failure.kind).to.equal("duplicate");
    expect((await Table("w_accounts").get(first).run()).code).to.equal("u1");
  });
});
