import { expect } from "chai";
import type { ValueProxy } from "@antelopejs/interface-database";
import type { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../../statement";
import { Compiled } from "../../test/compiled";
import { PlanNodes } from "../../test/plans";
import {
  NativeWrite,
  RegisterSales,
  type SalesRow,
  type SalesTables,
} from "../sales";
import { Reset } from "../writes-fixture";

/** A column of another type than text, its index, and values a list holds that are the key of no row. */
type OtherKey = readonly [
  table: string,
  key: string,
  index: string,
  strangers: readonly (string | number | null)[],
];

const CONVERTED: readonly OtherKey[] = [
  ["accounts", "_id", "accounts_pkey", ["042x", "", "99999999", 42, null]],
  ["contacts", "account_id", "contacts_account", ["7.5", "9".repeat(30), 7]],
  ["contacts", "_id", "contacts_pkey", ["not-a-uuid", "", 1, null]],
  ["accounts", "external_ref", "accounts_external_ref_key", ["not-a-uuid", 1]],
  ["accounts", "revenue", "accounts_revenue", ["80.22", 80.221, null]],
  ["accounts", "created_at", "accounts_created", ["2026-01-01", 7]],
  ["accounts", "last_seen", "accounts_last_seen", ["2026-01-01", 7]],
];

/** The rows whose keys a list holds, by their place in the table's own order. */
const LISTED = [40, 5, 12];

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

  for (const [table, key, index, strangers] of CONVERTED) {
    it(`finds the rows of '${table}' whose '${key}' a list names through ${index}`, async () => {
      const rows = await Table(table).orderBy("_id").slice(0, 50).run();
      const listed = rows.filter((_, place) => LISTED.includes(place));
      const values = LISTED.map((place) => rows[place][key]);
      const lookedUp = Table("flags")
        .map((flag: ValueProxy<SalesRow>) => ({
          found: [...strangers, ...values, values[0], flag.key("ref")],
        }))
        .lookup(Table(table).orderBy("_id"), "found", key);
      for (const { found } of await lookedUp.run()) {
        expect(found).to.deep.equal(listed);
      }
      const nodes = await PlanNodes(Compiled(lookedUp));
      const scans = nodes.filter((node) => node["Index Name"] === index);
      expect(scans.map((node) => node["Index Cond"]).join()).to.contain(
        "= ANY",
      );
    });
  }

  for (const extremum of ["min", "max"] as const) {
    it(`reads the ${extremum} of a decimal column through its index, not by scanning every row`, async () => {
      const nodes = await PlanNodes(
        Compiled(Table("accounts")[extremum]("revenue")),
      );
      expect(nodes.map((node) => node["Node Type"])).to.include("Limit");
    });
  }
});
