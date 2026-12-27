import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetDialect } from "../connection";
import { Compiled } from "./compiled";
import { OnSqlServer } from "./native-sql";
import { IndexName, IndexesRead, RowsRead } from "./plans";
import { Analyze } from "./tables";

const SCHEMA_ID = "filtered_paged_sort";
const INSTANCE = "one";
const ROWS = 10_000;
const BATCH = 1_000;
const PAGE = 30;
const STRIDE = 499;
const RANKS = 300;
const STATES = ["closed", "open", "pending", null];

interface Ticket {
  _id: string;
  state: string | null;
  rank: number;
}

const schema = new Schema<{ tickets: Ticket }>(SCHEMA_ID, {
  tickets: {
    fields: { state: "string", rank: "number" },
    indexes: { state: {}, rank: {} },
  },
});

const TICKETS = Array.from({ length: ROWS }, (_, number): Ticket => ({
  _id: `ticket-${(number * STRIDE) % ROWS}`,
  state: STATES[number % STATES.length],
  rank: (number * 7) % RANKS,
}));

function Tickets() {
  return schema.instance(INSTANCE).table("tickets");
}

function RankedBelow(rank: number) {
  return Tickets().filter((row) => row.key("rank").lt(rank));
}

function Ids(rows: readonly Ticket[]): string[] {
  return rows.map(({ _id }) => _id);
}

describe("a list sorted on one index and filtered on another, read page by page", function () {
  this.timeout(120_000);

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    for (let start = 0; start < ROWS; start += BATCH) {
      await Tickets()
        .insert(TICKETS.slice(start, start + BATCH))
        .run();
    }
    await Analyze(SCHEMA_ID, "tickets");
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  for (const direction of ["asc", "desc"] as const) {
    it(`answers each row once, ${direction}`, async () => {
      const kept = TICKETS.filter(({ rank }) => rank < RANKS / 3);
      const listed: string[] = [];
      for (let offset = 0; offset < kept.length; offset += PAGE) {
        const page = await RankedBelow(RANKS / 3)
          .orderBy("state", direction)
          .slice(offset, PAGE)
          .run();
        listed.push(...Ids(page));
      }

      expect(listed).to.have.members(Ids(kept));
    });

    it(`answers each row once where the filter fixes the sorted value, ${direction}`, async () => {
      const kept = TICKETS.filter(({ state }) => state === "open");
      const listed: string[] = [];
      for (let offset = 0; offset < kept.length; offset += PAGE) {
        const page = await RankedBelow(RANKS)
          .filter((row) => row.key("state").eq("open"))
          .orderBy("state", direction)
          .slice(offset, PAGE)
          .run();
        listed.push(...Ids(page));
      }

      expect(listed).to.have.members(Ids(kept));
    });
  }

  it("answers each row once where one index is sorted on twice, the last direction winning", async () => {
    const kept = TICKETS.filter(({ rank }) => rank < RANKS / 3);
    const listed: string[] = [];
    for (let offset = 0; offset < kept.length; offset += PAGE) {
      const page = await RankedBelow(RANKS / 3)
        .orderBy("state")
        .orderBy("state", "desc")
        .slice(offset, PAGE)
        .run();
      listed.push(...Ids(page));
    }

    expect(listed).to.have.members(Ids(kept));
  });

  it("reads the first page without every row the filter keeps on MySQL", async function () {
    if (GetDialect().id !== "mysql") {
      this.skip();
    }
    const page = RankedBelow(RANKS).orderBy("state").slice(0, PAGE);

    expect(await RowsRead(Compiled(page))).to.be.below(ROWS);
  });

  it("reads a page by the index its own filter calls for, whichever value came first, on SQL Server", async function () {
    if (!OnSqlServer()) {
      this.skip();
    }
    const page = (rank: number) =>
      RankedBelow(rank).orderBy("state").slice(0, PAGE);
    await page(0).run();

    expect(await IndexesRead(Compiled(page(RANKS)))).to.deep.equal([
      IndexName("tickets", "state"),
    ]);
    expect(await IndexesRead(Compiled(page(0)))).to.deep.equal([
      IndexName("tickets", "rank"),
    ]);
  });
});
