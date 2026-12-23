import { expect } from "chai";
import type { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../../statement";
import {
  NativeCount,
  RegisterSales,
  type SalesRow,
  type SalesTables,
} from "../sales";
import { Reset, Rows, WriteFailure } from "../writes-fixture";

let sales: Schema<SalesTables>;

const REFUSED: [string, SalesRow, string, string[]][] = [
  ["w_accounts", { code: "s1", status: "archived" }, "check", []],
  ["w_lines", { order_id: 1, line_no: 1, qty: 1.5 }, "invalid", ["qty"]],
];

describe("values a SQLite file refuses", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
    await Reset();
  });

  for (const [table, document, kind, fields] of REFUSED) {
    it(`refuses ${JSON.stringify(document)} for ${table} as ${kind}, writing nothing`, async () => {
      const failure = await WriteFailure(async () => {
        await sales.instance().table(table).insert(document).run();
      });
      expect(failure.kind).to.equal(kind);
      expect(failure.fields).to.deep.equal(fields);
      expect(
        await NativeCount(sql`SELECT COUNT(*) FROM ${Rows(table)}`),
      ).to.equal(0);
    });
  }

  it("keeps a value longer than its declared type says, as SQLite does", async () => {
    const [id] = await sales
      .instance()
      .table("w_accounts")
      .insert({ code: "longer than five" })
      .run();
    const row = await sales.instance().table("w_accounts").get(id).run();
    expect(row?.code).to.equal("longer than five");
  });
});
