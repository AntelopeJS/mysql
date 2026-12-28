import { expect } from "chai";

import { OwnTables } from "../own-table";

const own = OwnTables();

/** Amounts whose binary total is 2.4000000000000004. */
const AMOUNTS = [0.1, 0.2, 0.3, 0.7, 1.1];

/** Longer than the 4,000 characters a sized `nvarchar` holds, within the 8,000 a `varchar` does. */
const LONG = `${"a".repeat(4500)}b`;

describe("a value of SQL Server that a narrower type would change", function () {
  this.timeout(60_000);
  before(() => own.setup());
  after(() => own.teardown());

  it("is added up exactly where it is money, and averaged past its four decimals", async () => {
    const prices = await own.make(
      "x_prices",
      "id int NOT NULL PRIMARY KEY, price money, little smallmoney",
      { id: "number", price: "number", little: "number" },
    );
    await own.run(
      `INSERT INTO sales.x_prices VALUES ${AMOUNTS.map((amount, id) => `(${id}, ${amount}, ${amount})`).join(", ")}`,
    );
    expect(await prices().sum("price").run()).to.equal(2.4);
    expect(await prices().sum("little").run()).to.equal(2.4);
    await own.run(
      "DELETE FROM sales.x_prices",
      "INSERT INTO sales.x_prices VALUES (1, 0.0001, 0), (2, 0, 0), (3, 0, 0)",
    );
    expect(await prices().avg("price").run()).to.be.closeTo(0.0001 / 3, 1e-6);
    await own.run(
      "DELETE FROM sales.x_prices",
      "INSERT INTO sales.x_prices VALUES (1, 922337203685477.5807, 0), (2, 922337203685477.5807, 0)",
    );
    expect(await prices().sum("price").run()).to.equal(
      Number("1844674407370955.1614"),
    );
  });

  it("is ordered against a fraction as it is written, not as a whole number", async () => {
    const costs = await own.make(
      "x_costs",
      "id int NOT NULL PRIMARY KEY, exact decimal(10,2), cash money, units numeric(18,0)",
      { id: "number", exact: "number", cash: "number", units: "number" },
    );
    await own.run(
      "INSERT INTO sales.x_costs VALUES (1, 10, 10, 10), (2, 10.45, 10.45, 11), (3, 10.6, 10.6, 12)",
    );
    const past = (field: string) =>
      costs().filter((row) => row.key(field).gt(10.5));
    const from = (field: string) =>
      costs().filter((row) => row.key(field).ge(10.4));
    const ids = async (rows: ReturnType<typeof past>) =>
      (await rows.orderBy("id").run()).map((row) => row.id);
    for (const field of ["exact", "cash"]) {
      expect(await ids(past(field)), field).to.deep.equal([3]);
      expect(await ids(from(field)), field).to.deep.equal([2, 3]);
    }
    expect(await ids(past("units"))).to.deep.equal([2, 3]);
    expect(await ids(from("units"))).to.deep.equal([2, 3]);
    expect(await from("exact").delete().run()).to.equal(2);
  });

  it("is read, compared and written whole where it is a text of over 4,000 characters", async () => {
    const texts = await own.make(
      "x_texts",
      "id int NOT NULL PRIMARY KEY, body varchar(8000), fixed char(5000)",
      { id: "number", body: "string", fixed: "string" },
    );
    await own.run(
      "INSERT INTO sales.x_texts VALUES (1, REPLICATE('a', 4500) + 'b', REPLICATE('a', 4500) + 'b')",
    );
    const row = () => texts().get("1");
    expect(await row().run()).to.include({ body: LONG, fixed: LONG });
    expect(await row().update({ body: LONG }).run()).to.equal(0);
    const changed = LONG.replace("b", "c");
    expect(await row().update({ body: changed }).run()).to.equal(1);
    expect(await row().run()).to.include({ body: changed });
  });
});
