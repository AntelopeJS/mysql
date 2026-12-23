import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { WaitForSchemaReady } from "../../implementations/database/schema";
import { sql } from "../../statement";
import { Native, RegisterSales, type SalesRow } from "../sales";
import { WriteFailure } from "../writes-fixture";
import { RunAsOwner } from "./owner";

const SALES = "sales";
const DROP = "DROP TABLE IF EXISTS sales.w_watched, sales.w_watch_log";

describe("writes to a table of SQL Server with a trigger of the client's", function () {
  this.timeout(60_000);
  let schema: Schema<{ w_watched: SalesRow }>;
  const watched = () => schema.instance().table("w_watched");

  before(async () => {
    await RunAsOwner(
      DROP,
      "CREATE TABLE sales.w_watched (id int IDENTITY PRIMARY KEY, label nvarchar(20) NOT NULL, stamp rowversion)",
      "CREATE TABLE sales.w_watch_log (n int IDENTITY(1000, 1) PRIMARY KEY, label nvarchar(20))",
      "CREATE TRIGGER sales.w_watched_logs ON sales.w_watched AFTER INSERT, UPDATE, DELETE AS INSERT INTO sales.w_watch_log (label) SELECT COALESCE(i.label, d.label) FROM inserted AS i FULL JOIN deleted AS d ON d.id = i.id",
      "GRANT INSERT, UPDATE, DELETE ON sales.w_watched TO dms_client",
    );
    schema = new Schema<{ w_watched: SalesRow }>(SALES, {
      w_watched: {
        fields: { _id: "string", id: "number", label: "string" },
        indexes: {},
      },
    });
    await WaitForSchemaReady(SALES);
  });

  after(async () => {
    await RunAsOwner(DROP);
    await RegisterSales();
  });

  it("answer the keys of the table itself, whatever the trigger inserts elsewhere", async () => {
    const keys = await watched()
      .insert([{ label: "a" }, { label: "b" }, { label: "c" }])
      .run();
    expect(keys).to.deep.equal(["1", "2", "3"]);
    const [alone] = await watched().insert({ label: "d" }).run();
    expect(await watched().get(alone).run()).to.deep.equal({
      _id: "4",
      id: 4,
      label: "d",
    });
  });

  it("answer the rows they matched, not the ones the trigger wrote", async () => {
    const some = watched().filter((row) => row.key("id").le(2));
    expect(await some.update({ label: "x" }).run()).to.equal(2);
    expect(await some.delete().run()).to.equal(2);
    const logged = await Native(
      sql`SELECT label, COUNT(*) AS n FROM sales.w_watch_log GROUP BY label ORDER BY label`,
    );
    expect(logged).to.deep.equal([
      { label: "a", n: 1 },
      { label: "b", n: 1 },
      { label: "c", n: 1 },
      { label: "d", n: 1 },
      { label: "x", n: 4 },
    ]);
  });

  it("refuse a value longer than its column by the column, writing nothing", async () => {
    const failure = await WriteFailure(async () => {
      await watched()
        .insert({ label: "l".repeat(21) })
        .run();
    });
    expect(failure.kind).to.equal("invalid");
    expect(failure.fields).to.deep.equal(["label"]);
  });
});
