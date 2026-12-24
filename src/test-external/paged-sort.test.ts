import { expect } from "chai";
import type { ValueProxy } from "@antelopejs/interface-database";
import type { Schema } from "@antelopejs/interface-database/schema";

import { ident, int, sql } from "../statement";
import { Compiled } from "../test/compiled";
import { IndexesRead } from "../test/plans";
import {
  Native,
  RegisterSales,
  type SalesRow,
  type SalesTables,
} from "./sales";

const PAGE = 400;

const INDEXED = {
  status: /accounts_status/,
  external_ref: /external_ref|accounts_1/,
};
const ACCOUNTS = 20_000;
const ACCOUNTS_PAGE = 1_000;
/** The revenue of all but the last six accounts, which each hold more than the one before. */
const HIGH_REVENUE = 267_320;

let sales: Schema<SalesTables>;

function Lines() {
  return sales.instance().table("order_lines");
}

async function EveryPage(
  read: (offset: number) => Promise<SalesRow[]>,
): Promise<unknown[]> {
  const listed: unknown[] = [];
  for (
    let offset = 0;
    offset === 0 || offset === listed.length;
    offset += PAGE
  ) {
    const page = await read(offset);
    listed.push(...page.map((line) => [line.order_id, line.line_no]));
  }
  return listed;
}

describe("a sorted list of an external relation read page by page, where rows share the sorted value", function () {
  this.timeout(30_000);

  let expected: unknown[];

  before(async () => {
    sales = await RegisterSales();
    const lines = await Native(
      sql`SELECT order_id, line_no FROM sales.order_lines ORDER BY qty, order_id, line_no`,
    );
    expected = lines.map((line) => [
      Number(line.order_id),
      Number(line.line_no),
    ]);
  });

  it("answers each row once, tied rows in the order of a composite key", async () => {
    const listed = await EveryPage((offset) =>
      Lines().orderBy("qty").slice(offset, PAGE).run(),
    );
    expect(listed).to.deep.equal(expected);
  });

  it("answers each row once where the rows are reshaped without their key", async () => {
    const listed = await EveryPage((offset) =>
      Lines()
        .map((line: ValueProxy<SalesRow>) => ({
          order_id: line.key("order_id"),
          line_no: line.key("line_no"),
          sold: line.key("qty"),
        }))
        .orderBy("sold")
        .slice(offset, PAGE)
        .run(),
    );
    expect(listed).to.deep.equal(expected);
  });

  for (const [column, index] of Object.entries(INDEXED)) {
    it(`answers each row once, and reads a page through the index, on ${column}`, async () => {
      const page = (offset: number) =>
        sales
          .instance()
          .table("accounts")
          .orderBy(column)
          .slice(offset, ACCOUNTS_PAGE);
      const ids: unknown[] = [];
      for (let offset = 0; offset < ACCOUNTS; offset += ACCOUNTS_PAGE) {
        const accounts = await page(offset).run();
        ids.push(...accounts.map((account) => Number(account._id)));
      }
      const ordered = await Native(
        sql`SELECT id FROM sales.accounts ORDER BY ${ident(column)}, id`,
      );
      expect(ids).to.deep.equal(ordered.map(({ id }) => Number(id)));
      expect((await IndexesRead(Compiled(page(0)))).join()).to.match(index);
    });
  }

  it("cuts a nested query of the outer row, sorted on a unique column", async () => {
    const accounts = () => sales.instance().table("accounts");
    const listed = await accounts()
      .filter((account) => account.key("revenue").gt(HIGH_REVENUE))
      .map((account) => ({
        revenue: account.key("revenue"),
        from: accounts()
          .filter((other) => other.key("revenue").ge(account.key("revenue")))
          .orderBy("external_ref", "desc")
          .slice(1, 2)
          .map((other) => other.key("_id")),
      }))
      .run();

    const ordered = await Native(
      sql`SELECT id, revenue FROM sales.accounts WHERE revenue > ${int(HIGH_REVENUE)} ORDER BY external_ref DESC`,
    );
    expect(listed).to.have.length(ordered.length).above(2);
    for (const { revenue, from } of listed) {
      const ids = ordered
        .filter((account) => Number(account.revenue) >= Number(revenue))
        .map(({ id }) => String(id));
      expect(from).to.deep.equal(ids.slice(1, 3));
    }
  });
});
