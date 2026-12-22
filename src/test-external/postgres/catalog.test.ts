import { expect } from "chai";
import {
  ListRelations,
  SampleRows,
} from "@antelopejs/interface-database-catalog";

import { BIG_EVENTS_ROWS } from "../fixture";

const SALES = "sales";

describe("the catalog of an external PostgreSQL instance", function () {
  this.timeout(60_000);

  it("lists a partitioned table once, without its partitions", async () => {
    const listed = await ListRelations([SALES]);
    const names = listed.map((relation) => relation.name);
    expect(names).to.include("tags");
    expect(names).to.not.include("tags_0");
  });

  it("lists a materialized view as one, and neither its indexes nor its composite type", async () => {
    const listed = await ListRelations([SALES]);
    const signups = listed.filter(({ name }) => name.startsWith("daily"));
    expect(signups.map(({ name, kind }) => [name, kind])).to.deep.equal([
      ["daily_signups", "materialized"],
    ]);
  });

  it("estimates a table that was never analyzed from its live tuples", async () => {
    const listed = await ListRelations([SALES]);
    expect(listed.find(({ name }) => name === "big_events")).to.include({
      estimatedRows: BIG_EVENTS_ROWS,
      estimate: "live-tuples",
    });
  });

  it("samples rows inside a read-only transaction", async () => {
    const sample = await SampleRows({
      relation: "sales.v_transaction",
      limit: 1,
    });
    expect(sample.rows).to.deep.equal([[{ text: "on", truncated: false }]]);
  });
});
