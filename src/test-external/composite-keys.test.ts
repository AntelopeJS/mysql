import { expect } from "chai";
import type { Schema } from "@antelopejs/interface-database/schema";

import { type Sql, ident, param, sql } from "../statement";
import { OnPostgres } from "../test/native-sql";
import { NativeWrite, RegisterSales, type SalesTables } from "./sales";

let sales: Schema<SalesTables>;

function Table(tableId: string) {
  return sales.instance().table(tableId);
}

function Rows(table: string): Sql {
  return sql`${ident("sales")}.${ident(table)}`;
}

/** Key parts JSON writes with an escape: a newline, a tab, a control character, a quote and a backslash. */
const ESCAPED_PARTS = [
  "line\nbreak",
  "tab\there",
  "bell\u0007rings",
  'say "hi"',
  "back\\slash",
];

/** The parts the engine's text holds, where PostgreSQL's has no NUL. */
function Parts(): string[] {
  return OnPostgres() ? ESCAPED_PARTS : [...ESCAPED_PARTS, "nul\0char"];
}

async function Seed(table: string, parts: readonly string[]): Promise<void> {
  await NativeWrite(sql`DELETE FROM ${Rows(table)}`);
  for (const [at, part] of parts.entries()) {
    await NativeWrite(
      sql`INSERT INTO ${Rows(table)} (a, b, v) VALUES (${param(part)}, 1, ${param(at)})`,
    );
  }
}

describe("a composite key whose text part JSON escapes", function () {
  this.timeout(60_000);

  before(async () => {
    sales = await RegisterSales();
    await Seed("w_pairs", Parts());
  });

  it("finds each row again by the _id a read answers for it", async () => {
    const rows = await Table("w_pairs").run();
    expect(rows.map((row) => row.a)).to.have.members(Parts());
    for (const row of rows) {
      const again = await Table("w_pairs").get(String(row._id)).run();
      expect(again?.a, String(row._id)).to.equal(row.a);
    }
  });

  it("updates and deletes each row by that _id", async () => {
    for (const row of await Table("w_pairs").run()) {
      const id = String(row._id);
      expect(
        await Table("w_pairs").get(id).update({ v: 100 }).run(),
        id,
      ).to.equal(1);
      expect(await Table("w_pairs").get(id).delete().run(), id).to.equal(1);
    }
    expect(await Table("w_pairs").count().run()).to.equal(0);
  });
});
