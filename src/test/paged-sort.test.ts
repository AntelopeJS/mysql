import { expect } from "chai";
import type { ValueProxy } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

import { AcquireConnection, GetDialect } from "../connection";
import { Bind, lit, type Sql, sql } from "../statement";
import { GetTablePlan } from "../implementations/database/schema";
import { Compiled } from "./compiled";
import { OnPostgres, OnSqlServer } from "./native-sql";
import { IndexesRead, IndexName } from "./plans";
import { Analyze, Run } from "./tables";

const SCHEMA_ID = "paged_sort";
const INSTANCE = "one";
const ROWS = 1_400;
const PAGE = 200;
const SHORT_PAGE = 30;
/** Few enough of the rows that SQL Server finds them through an index for less than it scans them all. */
const SMALL_PAGE = 20;
/** SQL Server chooses a page by its row keys, then reads the rows, and sorts in both selects. */
const SELECTS_BY_KEY = 2;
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

/** How many tickets share the rank of each, found through an index, and a default no row needs. */
function RankedOrNone() {
  return Tickets()
    .map((row) => {
      const ranked = Tickets().filter((other) =>
        other.key("rank").eq(row.key("rank")),
      );
      return row.merge({ peers: ranked.count() });
    })
    .map((row) => row.merge({ peers: row.key("peers").default(0) }));
}

type Labelable = ValueProxy<Ticket & { label: string | null }>;

/** How many other tickets have the label of this one, which a query nested in the merge reads. */
function SharingLabel(row: Labelable) {
  const sharing = Tickets().filter((other) =>
    other.key("state").eq(row.key("label").default("none")),
  );
  return { sharing: sharing.count() };
}

const HIGH_RANK = 290;
/** A cut that starts among the tickets with a slug and reaches those without, or the other way round. */
const [SKIPPED, TAKEN] = [15, 8];

/** The tickets ranked over `rank`, by a field, the ones without where the engine sorts a missing value. */
function RankedOver(
  rank: number,
  name: "slug" | "queue",
  direction: Direction,
): string[] {
  const missing = OnPostgres() ? "~" : "";
  const ids = TICKETS.filter((ticket) => ticket.rank > rank)
    .map((ticket) => ({
      _id: ticket._id,
      key: `${ticket[name] ?? missing} ${ticket._id}`,
    }))
    .sort((a, b) => (a.key < b.key ? -1 : 1))
    .map(({ _id }) => _id);
  return direction === "asc" ? ids : ids.reverse();
}

const NESTED = {
  "of the row before": () =>
    Tickets()
      .map(Labelled)
      .map((row) => row.merge(SharingLabel(row))),
  "of its own row": () =>
    Tickets().map((row) => {
      const labelled = Labelled(row);
      return labelled.merge(SharingLabel(labelled));
    }),
};

/** Few tickets, and more of some states than of others. */
const FEW_TICKETS = TICKETS.slice(0, 30);
const FEW_SKIPPED = 3;
/** Four such pages at once stay under 1 GB of server memory. */
const PAGE_BYTES = 250_000_000;

/** How many tickets have another state than the label a first merge of the same callback lays, or than 1. */
function CountingOthers() {
  return Tickets().map((row) => {
    const labelled = Labelled(row);
    const others = Tickets().filter((other) =>
      other.key("state").ne(labelled.key("label").default(1)),
    );
    return labelled.merge({ others: others.count() });
  });
}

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

/** One of MariaDB's counters of a session, once its counters start over and it runs a statement. */
async function Counted(
  counter: "Handler_tmp_write" | "Handler_read_key" | "Max_memory_used",
  statement: Sql,
): Promise<number> {
  const held = await AcquireConnection();
  try {
    await held.apply(sql`FLUSH STATUS`);
    await held.read(statement);
    const [row] = await held.read(
      sql`SHOW SESSION STATUS LIKE ${lit(counter)}`,
    );
    return Number(row.get("Value"));
  } finally {
    held.release();
  }
}

/** How many rows MariaDB writes to temporary tables for a statement, one for each key a merge walks among them. */
function TemporaryRows(statement: Sql): Promise<number> {
  return Counted("Handler_tmp_write", statement);
}

describe("a page sorted on what a nested query answers from a merged field", () => {
  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Tickets().insert(FEW_TICKETS).run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("answers the page of the rows sorted on it, tied rows in _id order", async () => {
    const page = await CountingOthers()
      .orderBy("others")
      .slice(FEW_SKIPPED, SMALL_PAGE)
      .run();

    const counted = FEW_TICKETS.map(({ _id, state }) => ({
      _id,
      label: state,
      others: FEW_TICKETS.filter((other) => other.state !== (state ?? 1))
        .length,
    })).sort((a, b) => a.others - b.others || (a._id < b._id ? -1 : 1));
    expect(
      page.map(({ _id, label, others }) => ({ _id, label, others })),
    ).to.deep.equal(counted.slice(FEW_SKIPPED, FEW_SKIPPED + SMALL_PAGE));
  });

  it("takes MariaDB little memory, merged and read in one callback", async function () {
    if (GetDialect().id !== "mariadb") {
      this.skip();
    }
    const page = CountingOthers()
      .orderBy("others")
      .slice(FEW_SKIPPED, SMALL_PAGE);

    expect(await Counted("Max_memory_used", Compiled(page))).to.be.within(
      1,
      PAGE_BYTES,
    );
  });

  for (const [field, merged] of Object.entries(NESTED)) {
    it(`spells the query as often as an unpaged sort, over a field ${field}`, () => {
      const { spelling } = GetDialect();
      const sorted = merged().orderBy("sharing");
      const [page, unpaged] = [sorted.slice(0, PAGE), sorted].map(
        (query) =>
          Bind(Compiled(query), spelling).sql.split("COUNT(").length - 1,
      );
      const selects = OnSqlServer() ? SELECTS_BY_KEY : 1;

      expect(page).to.be.within(1, selects * unpaged);
    });
  }
});

/** Run over the list's own rows: PostgreSQL plans its pages otherwise once a second seeding leaves dead rows. */
function TestSortedDefaults(): void {
  it("sorts by the default a second merge lays over a merged field", async () => {
    const lastNamed = ROWS / 2 - 1;

    expect(await LabelsFrom(lastNamed)).to.deep.equal(
      LABELS.slice(lastNamed, lastNamed + PAGE),
    );
  });

  it("runs a nested query once a row on MariaDB, sorted on its default", async function () {
    if (GetDialect().id !== "mariadb") {
      this.skip();
    }
    const page = RankedOrNone().orderBy("peers").slice(0, SHORT_PAGE);

    expect(await Counted("Handler_read_key", Compiled(page))).to.be.within(
      ROWS,
      3 * ROWS,
    );
  });

  it("sorts by the default laid over what a nested query answers", async () => {
    const peers = TICKETS.map(
      ({ rank }) => TICKETS.filter((other) => other.rank === rank).length,
    ).sort((a, b) => b - a);
    const lastOfMost = peers.lastIndexOf(peers[0]);

    const page = await RankedOrNone()
      .orderBy("peers", "desc")
      .slice(lastOfMost, PAGE)
      .run();

    expect(page.map((row) => row.peers)).to.deep.equal(
      peers.slice(lastOfMost, lastOfMost + PAGE),
    );
  });
}

function TestNestedCuts(): void {
  for (const direction of ["asc", "desc"] as const) {
    it(`cuts a nested query of the outer row, sorted on a unique field, ${direction}`, async () => {
      const listed = await Tickets()
        .filter((row) => row.key("rank").gt(HIGH_RANK))
        .map((row) => {
          const cut = Tickets()
            .filter((other) => other.key("rank").gt(row.key("rank")))
            .orderBy("slug", direction)
            .slice(SKIPPED, TAKEN);
          return {
            rank: row.key("rank"),
            over: cut.map((other) => other.key("_id")),
            named: cut
              .filter((other) => other.key("_id").ne(row.key("_id")))
              .map((other) => other.key("_id")),
          };
        })
        .run();

      expect(listed).to.have.length(
        RankedOver(HIGH_RANK, "slug", "asc").length,
      );
      for (const { rank, over, named } of listed) {
        const expected = RankedOver(rank, "slug", direction).slice(
          SKIPPED,
          SKIPPED + TAKEN,
        );
        expect({ over, named }, `over ${rank}`).to.deep.equal({
          over: expected,
          named: expected,
        });
      }
    });

    it(`cuts a nested merge of the outer row, tied rows in one _id order, ${direction}`, async () => {
      const listed = await Tickets()
        .filter((row) => row.key("rank").gt(HIGH_RANK))
        .map((row) =>
          Tickets()
            .filter((other) => other.key("rank").gt(HIGH_RANK))
            .map((other) => other.merge({ from: row.key("_id") }))
            .orderBy("queue", direction)
            .slice(SKIPPED, TAKEN)
            .map((other) => other.key("_id")),
        )
        .run();

      const ranked = RankedOver(HIGH_RANK, "queue", direction);
      const expected = ranked.slice(SKIPPED, SKIPPED + TAKEN);
      expect(listed).to.deep.equal(ranked.map(() => expected));
    });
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

  TestNestedCuts();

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

  TestSortedDefaults();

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
