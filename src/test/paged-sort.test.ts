import { expect } from "chai";
import type { ValueProxy } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

import { AcquireConnection, GetDialect } from "../connection";
import { type Sql, sql } from "../statement";
import { GetTablePlan } from "../implementations/database/schema";
import { Compiled } from "./compiled";
import { OnSqlServer } from "./native-sql";
import { IndexesRead, IndexName } from "./plans";
import { Analyze, Run } from "./tables";

const SCHEMA_ID = "paged_sort";
const INSTANCE = "one";
const ROWS = 1_400;
const PAGE = 200;
const SHORT_PAGE = 30;
/** Few enough of the rows that SQL Server finds them through an index for less than it scans them all. */
const SMALL_PAGE = 20;
const STRIDE = 499;
const STATES = ["closed", "open", "pending", null];

interface Ticket {
  _id: string;
  state: string | null;
  queue: string | null;
  slug: string | null;
  tags: string[];
  rank: number;
  note: string;
}

interface Listed {
  readonly id: string;
  readonly value: unknown;
}

const schema = new Schema<{ tickets: Ticket }>(SCHEMA_ID, {
  tickets: {
    fields: {
      state: "string",
      queue: "string",
      slug: "string",
      tags: "string[]",
      rank: "number",
      note: "string",
    },
    indexes: {
      state: {},
      rank: {},
      slug: { unique: true },
      tags: { multi: true },
    },
  },
});

const TICKETS = Array.from({ length: ROWS }, (_, position): Ticket => {
  const number = (position * STRIDE) % ROWS;
  const state = STATES[number % STATES.length];
  return {
    _id: `ticket-${String(number).padStart(4, "0")}`,
    state,
    queue: state,
    slug: number % 2 === 0 ? `slug-${number}` : null,
    tags: [`tag-${number % 3}`, "all"],
    rank: Math.floor((number * 7) % 300),
    note: "x".repeat(200),
  };
});

function Tickets() {
  return schema.instance(INSTANCE).table("tickets");
}

type Direction = "asc" | "desc";
type ReadPage = (direction: Direction, offset: number) => Promise<Listed[]>;

function OnField(name: "state" | "queue" | "slug" | "rank" | "tags"): ReadPage {
  return async (direction, offset) => {
    const page = await Tickets()
      .orderBy(name, direction)
      .slice(offset, PAGE)
      .run();
    return page.map((row) => ({ id: row._id, value: String(row[name]) }));
  };
}

function Labelled(row: ValueProxy<Ticket>) {
  return row.merge({ label: row.key("state") });
}

/** A computed field and its default, which replaces the null of half the rows and sorts after the rest. */
function LabelledOrUnnamed() {
  return Tickets()
    .map((row) => row.merge({ label: row.key("slug") }))
    .map((row) => row.merge({ label: row.key("label").default("unnamed") }));
}

const LABELS = TICKETS.map(({ slug }) => slug ?? "unnamed").sort();

async function LabelsFrom(offset: number): Promise<unknown[]> {
  const sorted = LabelledOrUnnamed().orderBy("label");
  const page = await sorted.slice(offset, PAGE).run();
  return page.map(({ label }) => label);
}

const MERGED = {
  "a merged field": () => Tickets().map(Labelled),
  "a merged field with a default": LabelledOrUnnamed,
};

function WithoutId(row: ValueProxy<Ticket>) {
  return { ticket: row.key("_id"), label: row.key("queue") };
}

const SORTS = {
  "an indexed field": OnField("state"),
  "an indexed number": OnField("rank"),
  "a unique field many rows leave null": OnField("slug"),
  "a list whose elements are indexed": OnField("tags"),
  "an unindexed field": OnField("queue"),
  "a field merged into each row": async (direction, offset) => {
    const page = await Tickets()
      .map(Labelled)
      .orderBy("label", direction)
      .slice(offset, PAGE)
      .run();
    return page.map((row) => ({ id: row._id, value: row.label ?? null }));
  },
  "rows reshaped without their _id": async (direction, offset) => {
    const page = await Tickets()
      .map(WithoutId)
      .orderBy("label", direction)
      .slice(offset, PAGE)
      .run();
    return page.map((row) => ({ id: row.ticket, value: row.label ?? null }));
  },
  "rows reshaped, then filtered": async (direction, offset) => {
    const page = await Tickets()
      .map(WithoutId)
      .filter((row) => row.key("ticket").ne("none"))
      .orderBy("label", direction)
      .slice(offset, PAGE)
      .run();
    return page.map((row) => ({ id: row.ticket, value: row.label ?? null }));
  },
} satisfies Record<string, ReadPage>;

async function EveryPage(
  read: ReadPage,
  direction: Direction,
): Promise<Listed[]> {
  const listed: Listed[] = [];
  for (let offset = 0; offset < ROWS; offset += PAGE) {
    const page = await read(direction, offset);
    listed.push(...page);
    await Tickets()
      .getAll(page.map(({ id }) => id))
      .update({ note: "x".repeat(200 + offset) })
      .run();
  }
  return listed;
}

function TiedIds(listed: readonly Listed[]): string[][] {
  const tied = new Map<unknown, string[]>();
  for (const { id, value } of listed) {
    tied.set(value, [...(tied.get(value) ?? []), id]);
  }
  return [...tied.values()];
}

/** How many rows MariaDB writes to temporary tables for a statement, one for each key a merge walks among them. */
async function TemporaryRows(statement: Sql): Promise<number> {
  const held = await AcquireConnection();
  try {
    const written = async () => {
      const [row] = await held.read(
        sql`SHOW SESSION STATUS LIKE 'Handler_tmp_write'`,
      );
      return Number(row.get("Value"));
    };
    const before = await written();
    await held.read(statement);
    return (await written()) - before;
  } finally {
    held.release();
  }
}

describe("a sorted list read page by page, where rows share the sorted value", function () {
  this.timeout(120_000);

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Tickets().insert(TICKETS).run();
    await Analyze(SCHEMA_ID, "tickets");
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  for (const name of ["state", "slug"] as const) {
    for (const offset of [0, ROWS - PAGE]) {
      it(`reads the page at ${offset} of a sort on '${name}' through its index`, async () => {
        const isScannedForLess = OnSqlServer() && offset === 0;
        const page = Tickets()
          .orderBy(name)
          .slice(offset, isScannedForLess ? SMALL_PAGE : PAGE);
        expect(await IndexesRead(Compiled(page))).to.include(
          IndexName("tickets", name),
        );
      });
    }
  }

  for (const [name, read] of Object.entries(SORTS)) {
    it(`answers each row once, tied rows in _id order, ascending on ${name}`, async () => {
      const listed = await EveryPage(read, "asc");

      expect(listed.map(({ id }) => id)).to.have.members(
        TICKETS.map((ticket) => ticket._id),
      );
      for (const ids of TiedIds(listed)) {
        expect(ids).to.deep.equal([...ids].sort());
      }
    });

    it(`answers each row once, tied rows in one _id order, descending on ${name}`, async () => {
      const listed = await EveryPage(read, "desc");

      expect(listed.map(({ id }) => id)).to.have.members(
        TICKETS.map((ticket) => ticket._id),
      );
      const tied = TiedIds(listed);
      expect([
        tied.map((ids) => [...ids].sort()),
        tied.map((ids) => [...ids].sort().reverse()),
      ]).to.deep.include(tied);
    });
  }

  it("sorts by the value merged over a field the table stores", async () => {
    const page = await Tickets()
      .map((row) => row.merge({ state: row.key("rank") }))
      .orderBy("state", "desc")
      .slice(PAGE, PAGE)
      .run();

    const ranks = TICKETS.map(({ rank }) => rank).sort((a, b) => b - a);
    expect(page.map(({ state }) => state)).to.deep.equal(
      ranks.slice(PAGE, 2 * PAGE),
    );
  });

  it("sorts by the default a second merge lays over a merged field", async () => {
    const lastNamed = ROWS / 2 - 1;

    expect(await LabelsFrom(lastNamed)).to.deep.equal(
      LABELS.slice(lastNamed, lastNamed + PAGE),
    );
  });

  for (const [field, merged] of Object.entries(MERGED)) {
    it(`merges the rows of the page alone on MariaDB, sorted on ${field}`, async function () {
      if (GetDialect().id !== "mariadb") {
        this.skip();
      }
      const page = merged().orderBy("label").slice(0, PAGE);

      const unsorted = await TemporaryRows(Compiled(merged().slice(0, PAGE)));
      expect(await TemporaryRows(Compiled(page))).to.be.within(1, 2 * unsorted);
    });
  }

  it("answers the page of a sort whose index is not built", async () => {
    const plan = GetTablePlan(SCHEMA_ID, "tickets");
    await Run(GetDialect().ddl.dropIndex(plan, IndexName("tickets", "rank")));

    const page = await Tickets().orderBy("rank").slice(0, PAGE).run();

    const ranks = TICKETS.map(({ rank }) => rank).sort((a, b) => a - b);
    expect(page.map(({ rank }) => rank)).to.deep.equal(ranks.slice(0, PAGE));
  });

  describe("once its index is dropped", () => {
    const ids = TICKETS.map((ticket) => ticket._id);

    function ShortPages(direction: Direction) {
      return Array.from({ length: Math.ceil(ROWS / SHORT_PAGE) }, (_, number) =>
        Tickets()
          .orderBy("state", direction)
          .slice(number * SHORT_PAGE, SHORT_PAGE),
      );
    }

    before(async () => {
      const plan = GetTablePlan(SCHEMA_ID, "tickets");
      const index = IndexName("tickets", "state");
      await Run(GetDialect().ddl.dropIndex(plan, index));
    });

    for (const direction of ["asc", "desc"] as const) {
      it(`answers each row once, ${direction}`, async () => {
        const listed: string[] = [];
        for (const page of ShortPages(direction)) {
          listed.push(...(await page.run()).map(({ _id }) => _id));
        }

        expect(listed).to.have.members(ids);
      });
    }

    it("answers each row once through cursors", async () => {
      const listed: string[] = [];
      for (const page of ShortPages("asc")) {
        for await (const { _id } of page) {
          listed.push(_id);
        }
      }

      expect(listed).to.have.members(ids);
    });

    it("updates each row once", async () => {
      for (const page of ShortPages("asc")) {
        await page.update((row) => ({ rank: row.key("rank").add(ROWS) })).run();
      }

      const updated = await Tickets().orderBy("_id").run();
      const ranks = new Map(TICKETS.map(({ _id, rank }) => [_id, rank + ROWS]));
      expect(
        updated.filter(({ _id, rank }) => rank !== ranks.get(_id)),
      ).to.deep.equal([]);
    });
  });
});
