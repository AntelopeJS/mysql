import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import {
  Schemas,
  WaitForSchemaReady,
} from "../../implementations/database/schema";

const SCHEMA_ID = "one_name_columns";
const SMILE = "mood😀";
const PARTY = "mood🎉";
const CLAIMED = `claimed by both column '${SMILE}' and column '${PARTY}'`;

function Items(...names: string[]) {
  const fields = Object.fromEntries(
    names.map((name) => [name, "string"] as const),
  );
  return new Schema<{ items: Record<string, string> }>(SCHEMA_ID, {
    items: { fields, indexes: {} },
  })
    .instance()
    .table("items");
}

async function Refusal(...names: string[]): Promise<string> {
  Items(...names);
  return WaitForSchemaReady(SCHEMA_ID).then(
    () => "converged",
    (error: unknown) => String(error),
  );
}

describe("two columns of a table whose names SQL Server reads as one", function () {
  this.timeout(30_000);

  after(() => Schemas.unregister(SCHEMA_ID));

  it("are refused by both names in a new table", async () => {
    expect(await Refusal(SMILE, PARTY)).to.contain(CLAIMED);
  });

  it("are refused where one is a column of the module's own", async () => {
    expect(await Refusal("_extra😀")).to.contain(
      "claimed by both column '_extra😀' and column '_extra'",
    );
  });

  it("are refused beside a column the table holds, which keeps its name and its values", async () => {
    const row = { _id: "1", [SMILE]: "glad" };
    await Items(SMILE).insert(row).run();

    expect(await Refusal(SMILE, PARTY)).to.contain(CLAIMED);
    expect(await Refusal(PARTY)).to.contain(CLAIMED);

    const read = await Items(SMILE, "other").get("1").run();
    expect(read).to.include(row);
  });
});
