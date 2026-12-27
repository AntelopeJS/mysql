import { expect } from "chai";
import { CheckReference } from "@antelopejs/interface-database-catalog";

import { OwnTables } from "./own-table";

const own = OwnTables();

describe("a reference between numbers of two types", function () {
  this.timeout(60_000);
  before(() => own.setup());
  after(() => own.teardown());

  it("is found by the number, however each type writes it", async () => {
    await own.make("r_owners", "id decimal(10,2) NOT NULL PRIMARY KEY", {
      id: "number",
    });
    await own.make("r_items", "id int NOT NULL PRIMARY KEY, owner_id int", {
      id: "number",
      owner_id: "number",
    });
    await own.run(
      "INSERT INTO sales.r_owners VALUES (1), (2)",
      "INSERT INTO sales.r_items VALUES (1, 1), (2, 2), (3, 3), (4, 1)",
    );
    const match = await CheckReference({
      from: { relation: "sales.r_items", column: "owner_id" },
      to: { relation: "sales.r_owners", column: "id" },
    });
    expect(match.status === "ok" && match.value.containment).to.equal(0.75);
  });
});
