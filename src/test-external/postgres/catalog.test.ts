import { expect } from "chai";
import {
  DescribeRelations,
  ListRelations,
  Profile,
  SampleRows,
} from "@antelopejs/interface-database-catalog";

import { BIG_EVENTS_ROWS } from "../fixture";
import { OwnTables } from "../own-table";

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

describe("the key of a PostgreSQL table with a unique index alone", function () {
  this.timeout(60_000);

  const own = OwnTables();
  before(() => own.setup());
  after(() => own.teardown());

  for (const [name, columns, key] of [
    [
      "covering",
      "id int NOT NULL, note text, UNIQUE (id) INCLUDE (note)",
      { columns: ["id"], source: "unique" },
    ],
    [
      "covering_nullable",
      "id int, note text NOT NULL, UNIQUE (id) INCLUDE (note)",
      null,
    ],
  ] as const) {
    it(`takes the indexed columns of ${name}, whatever it includes`, async () => {
      await own.run(`CREATE TABLE sales.${name} (${columns})`);
      try {
        const [described] = await DescribeRelations([`sales.${name}`]);
        expect(described.key).to.deep.equal(key);
      } finally {
        await own.run(`DROP TABLE sales.${name}`);
      }
    });
  }
});

describe("a profile of a PostgreSQL schema whose name holds a dot", function () {
  this.timeout(60_000);

  const own = OwnTables();
  before(async () => {
    await own.setup();
    await own.run(
      'CREATE SCHEMA "north.shop"',
      'CREATE TABLE "north.shop".parents (id int PRIMARY KEY)',
      'CREATE TABLE "north.shop"."own.children" (id int PRIMARY KEY, parent int REFERENCES "north.shop".parents)',
      'INSERT INTO "north.shop".parents VALUES (1), (2)',
      'INSERT INTO "north.shop"."own.children" VALUES (1, 1), (2, 1), (3, 1)',
    );
  });
  after(async () => {
    await own.run('DROP SCHEMA "north.shop" CASCADE');
    await own.teardown();
  });

  it("counts children per parent", async () => {
    const { references } = await Profile({
      relation: "north.shop.own.children",
    });
    expect(references.map(({ fanOut }) => fanOut)).to.deep.equal([
      {
        status: "ok",
        value: { average: 3, max: 3, parentsWithoutChildren: 1 },
      },
    ]);
  });
});
