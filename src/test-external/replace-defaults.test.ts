import { expect } from "chai";
import type { Schema } from "@antelopejs/interface-database/schema";

import { ident, sql } from "../statement";
import { NativeWrite, RegisterSales, type SalesTables } from "./sales";

let sales: Schema<SalesTables>;

describe("a replace that leaves out a field with a DEFAULT", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
  });
  beforeEach(async () => {
    await NativeWrite(sql`DELETE FROM sales.w_defaults`);
    await NativeWrite(
      sql`INSERT INTO sales.w_defaults (id, label) VALUES (1, 'a')`,
    );
  });
  after(async () => {
    await NativeWrite(sql`DELETE FROM sales.w_defaults`);
  });

  const Row = () => sales.instance().table("w_defaults").get("1");
  const CONSTANTS = ["word", "memo", "doc", "amount", "day"] as const;

  for (const [field, changed] of [
    ["word", sql`'other'`],
    ["memo", sql`'other'`],
    ["doc", sql`'{"k": 2}'`],
    ["amount", sql`2`],
    ["day", sql`'2001-02-03'`],
  ] as const) {
    it(`writes the default of ${field} and answers 1, then 0`, async () => {
      const inserted = await Row().run();
      await NativeWrite(
        sql`UPDATE sales.w_defaults SET ${ident(field)} = ${changed}`,
      );
      const { [field]: _, ...rest } = await Row().run();
      expect(await Row().replace(rest).run()).to.equal(1);
      expect(await Row().run()).to.deep.equal(inserted);
      expect(await Row().replace(rest).run()).to.equal(0);
    });

    it(`writes the default of ${field} where it is given as undefined`, async () => {
      const inserted = await Row().run();
      await NativeWrite(
        sql`UPDATE sales.w_defaults SET ${ident(field)} = ${changed}`,
      );
      const { [field]: _, ...rest } = await Row().run();
      expect(
        await Row()
          .replace({ ...rest, [field]: undefined })
          .run(),
      ).to.equal(1);
      expect(await Row().run()).to.deep.equal(inserted);
    });
  }

  it("answers 0 where every field it leaves out holds its default", async () => {
    const row = await Row().run();
    const left = new Set<string>(CONSTANTS);
    const rest = Object.fromEntries(
      Object.entries(row).filter(([field]) => !left.has(field)),
    );
    expect(await Row().replace(rest).run()).to.equal(0);
  });

  it("answers 1 for a default that gives a new value each time", async () => {
    const { num, ...rest } = await Row().run();
    expect(await Row().replace(rest).run()).to.equal(1);
    expect((await Row().run()).num).to.not.equal(num);
  });
});
