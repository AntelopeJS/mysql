import { expect } from "chai";
import {
  ListRelations,
  type RelationSummary,
} from "@antelopejs/interface-database-catalog";
import { Schema } from "@antelopejs/interface-database/schema";

import { WaitForSchemaReady } from "../../implementations/database/schema";
import { RegisterSales } from "../sales";

const SALES = "sales";

function Named(relations: RelationSummary[], name: string): RelationSummary {
  const found = relations.find((relation) => relation.name === name);
  if (!found) throw new Error(`no relation ${name} was listed`);
  return found;
}

describe("the catalog of a SQLite file", function () {
  this.timeout(30_000);

  it("names its one schema after the file, and lists no table of SQLite's own", async () => {
    const listed = await ListRelations();
    expect(new Set(listed.map(({ schema }) => schema))).to.deep.equal(
      new Set([SALES]),
    );
    expect(
      listed.filter(({ name }) => name.startsWith("sqlite_")),
    ).to.deep.equal([]);
  });

  it("reports every table as writable, and a view as readable alone", async () => {
    const listed = await ListRelations([SALES]);
    expect(Named(listed, "accounts").writes).to.deep.equal({
      insert: true,
      update: true,
      delete: true,
    });
    expect(Named(listed, "big_accounts").writes).to.deep.equal({
      insert: false,
      update: false,
      delete: false,
    });
  });
});

describe("a column of a view with no declared type", function () {
  this.timeout(30_000);
  after(RegisterSales);

  it("is read as what its field is declared, and as absent where its value is not one", async () => {
    const schema = new Schema<{
      daily_signups: { day: Date; n: number };
    }>(SALES, {
      daily_signups: { fields: { day: "date", n: "number" }, indexes: {} },
    });
    await WaitForSchemaReady(SALES);
    const [row] = await schema
      .instance()
      .table("daily_signups")
      .orderBy("day")
      .slice(0, 1)
      .run();
    expect(row).to.deep.equal({
      day: new Date("2026-01-01T00:00:00.000Z"),
      n: 66,
    });
  });
});
