import { expect } from "chai";
import type { ValueProxy } from "@antelopejs/interface-database";
import type { Schema } from "@antelopejs/interface-database/schema";

import { Compiled } from "../../test/compiled";
import { IndexesRead } from "../../test/plans";
import {
  KeyIndex,
  RegisterSales,
  type SalesRow,
  type SalesTables,
} from "../sales";

/** A column of another type than text, its index, and values a list holds that are the key of no row. */
type OtherKey = readonly [
  table: string,
  key: string,
  index: () => string,
  strangers: readonly (string | number | null)[],
];

const CONVERTED: readonly OtherKey[] = [
  [
    "accounts",
    "_id",
    () => KeyIndex("accounts"),
    ["042x", "", "99999999", null],
  ],
  ["contacts", "account_id", () => "contacts_account", ["7.5", "9".repeat(30)]],
  ["accounts", "revenue", () => "accounts_revenue", [80.221, null]],
  ["accounts", "score", () => "accounts_score", [7.5, null]],
];

/** The rows whose keys a list holds, by their place in the table's own order. */
const LISTED = [40, 5, 12];

let sales: Schema<SalesTables>;

function Table(tableId: string) {
  return sales.instance().table(tableId);
}

describe("the indexes SQLite reads an external relation through", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
  });

  for (const [table, key, index, strangers] of CONVERTED) {
    it(`finds the rows of '${table}' whose '${key}' a list names through ${key}'s index`, async () => {
      const rows = await Table(table).orderBy("_id").slice(0, 50).run();
      const values = LISTED.map((place) => rows[place][key]);
      const named = await Table(table)
        .orderBy("_id")
        .filter((row) =>
          row.key(key).eq(values[0]).or(row.key(key).eq(values[1])),
        )
        .run();
      const third = await Table(table)
        .orderBy("_id")
        .filter((row) => row.key(key).eq(values[2]))
        .run();
      const expected = [...new Set([...named, ...third].map((row) => row._id))];
      const lookedUp = Table("flags")
        .map((flag: ValueProxy<SalesRow>) => ({
          found: [...strangers, ...values, values[0], flag.key("ref")],
        }))
        .lookup(Table(table).orderBy("_id"), "found", key);
      for (const { found } of await lookedUp.run()) {
        expect(found.map((row: SalesRow) => row._id)).to.have.members(expected);
      }
      expect(await IndexesRead(Compiled(lookedUp))).to.include(index());
    });
  }
});
