import { expect } from "chai";
import type { ValueProxy } from "@antelopejs/interface-database";
import type { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../statement";
import {
  Native,
  RegisterSales,
  type SalesRow,
  type SalesTables,
} from "./sales";

const PAGE = 400;

let sales: Schema<SalesTables>;

function Lines() {
  return sales.instance().table("order_lines");
}

/** Every page of the lines, sorted on a value a seventh of them share. */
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
});
