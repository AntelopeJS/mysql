import { expect } from "chai";
import type { ValueProxy } from "@antelopejs/interface-database";
import type { Schema } from "@antelopejs/interface-database/schema";

import { GetDialect } from "../../connection";
import { Compiled } from "../../test/compiled";
import { IndexesRead } from "../../test/plans";
import { RegisterSales, type SalesRow, type SalesTables } from "../sales";

/** A column an index of the client's database leads with, as the other key of a lookup. */
interface OtherKey {
  readonly table: string;
  readonly key: string;
  readonly index: string;
  /** Values the list holds that are the key of no row, though the column's type may take them. */
  readonly strangers: readonly (string | number | null)[];
}

const KEYS: readonly OtherKey[] = [
  {
    table: "accounts",
    key: "_id",
    index: "PRIMARY",
    strangers: ["042", "42abc", "", "99999999", 42, null],
  },
  {
    table: "accounts",
    key: "name",
    index: "accounts_name",
    strangers: ["ACCT 7", "😀", 7, null],
  },
  {
    table: "accounts",
    key: "revenue",
    index: "accounts_revenue",
    strangers: ["80.22", 80.221, null],
  },
  {
    table: "accounts",
    key: "created_at",
    index: "accounts_created",
    strangers: ["2026-01-01", 7],
  },
  {
    table: "contacts",
    key: "_id",
    index: "PRIMARY",
    strangers: ["not-a-uuid", 1],
  },
  {
    table: "contacts",
    key: "account_id",
    index: "contacts_account",
    strangers: ["7.5", 7, null],
  },
  {
    table: "contacts",
    key: "created_at",
    index: "contacts_created",
    strangers: ["2026-03-01"],
  },
];

/** The rows whose keys a list holds, by their place in the table's own order. */
const LISTED = [40, 5, 12];

let sales: Schema<SalesTables>;

function Table(name: string) {
  return sales.instance().table(name);
}

/** Every row of `flags` with a list of the values and of a column of its own, so the list is the row's. */
function Lists(values: readonly SalesRow[string][]) {
  return Table("flags").map((flag: ValueProxy<SalesRow>) => ({
    found: [...values, flag.key("ref")],
  }));
}

describe("a lookup on a list against an external relation", function () {
  this.timeout(60_000);

  before(async () => {
    sales = await RegisterSales();
  });

  for (const { table, key, index, strangers } of KEYS) {
    it(`finds the rows of '${table}' whose '${key}' the list holds, by '_id', through ${index}`, async () => {
      const rows = await Table(table).orderBy("_id").slice(0, 50).run();
      const listed = rows.filter((_, place) => LISTED.includes(place));
      const values = LISTED.map((place) => rows[place][key]);
      const lookedUp = Lists([...strangers, ...values, values[0]]).lookup(
        Table(table),
        "found",
        key,
      );
      for (const { found } of await lookedUp.run()) {
        expect(found).to.deep.equal(listed);
      }
      expect(await IndexesRead(Compiled(lookedUp))).to.include(index);
    });
  }

  it("keeps the looked-up query's order, and gives its ties the order a scan gives them", async () => {
    const accounts = Table("accounts").orderBy("score", "desc");
    const lookedUp = Lists(["207", "3", "107", "7"]).lookup(
      accounts.pluck("_id", "score"),
      "found",
      "_id",
    );
    const tied = ["7", "107", "207"].map((_id) => ({ _id, score: 7 }));
    const inOrder = GetDialect().id === "mariadb" ? tied.reverse() : tied;
    for (const { found } of await lookedUp.run()) {
      expect(found).to.deep.equal([...inOrder, { _id: "3", score: 3 }]);
    }
    expect(await IndexesRead(Compiled(lookedUp))).to.include("PRIMARY");
  });
});
