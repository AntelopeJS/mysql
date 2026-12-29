import { expect } from "chai";
import type { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../../statement";
import {
  NativeCount,
  RegisterSales,
  type SalesRow,
  type SalesTables,
} from "../sales";
import { OwnTables } from "../own-table";
import { Reset, Rows, WriteFailure } from "../writes-fixture";

let sales: Schema<SalesTables>;

const REFUSED: [string, SalesRow, string, string[]][] = [
  ["w_accounts", { code: "s1", status: "archived" }, "check", []],
  ["w_lines", { order_id: 1, line_no: 1, qty: 1.5 }, "invalid", ["qty"]],
];

describe("values a SQLite file refuses", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
    await Reset();
  });

  for (const [table, document, kind, fields] of REFUSED) {
    it(`refuses ${JSON.stringify(document)} for ${table} as ${kind}, writing nothing`, async () => {
      const failure = await WriteFailure(async () => {
        await sales.instance().table(table).insert(document).run();
      });
      expect(failure.kind).to.equal(kind);
      expect(failure.fields).to.deep.equal(fields);
      expect(
        await NativeCount(sql`SELECT COUNT(*) FROM ${Rows(table)}`),
      ).to.equal(0);
    });
  }

  it("keeps a value longer than its declared type says, as SQLite does", async () => {
    const [id] = await sales
      .instance()
      .table("w_accounts")
      .insert({ code: "longer than five" })
      .run();
    const row = await sales.instance().table("w_accounts").get(id).run();
    expect(row?.code).to.equal("longer than five");
  });
});

describe("a write a table of a SQLite file changes or refuses by itself", function () {
  this.timeout(30_000);

  const own = OwnTables();
  before(() => own.setup());
  after(() => own.teardown());

  it("names every column of a composite unique constraint without its table", async () => {
    const pairs = await own.make(
      "w_unique_pairs",
      "id INTEGER PRIMARY KEY, a INTEGER, b INTEGER, UNIQUE (a, b)",
      { a: "number", b: "number" },
    );
    await pairs().insert({ a: 1, b: 2 }).run();
    const failure = await WriteFailure(async () => {
      await pairs().insert({ a: 1, b: 2 }).run();
    });
    expect(failure.kind).to.equal("duplicate");
    expect(failure.constraint).to.equal("a, b");
    expect(failure.message).to.contain('unique "a, b"');
  });

  it("keeps the whole day of a year that has a sign and six digits", async () => {
    const days = await own.make(
      "w_far_days",
      "id TEXT PRIMARY KEY, on_day DATE",
      {
        on_day: "date",
      },
    );
    const rows = ["-000043-03-15", "+010000-01-02"].map((day) => ({
      _id: day,
      on_day: new Date(day),
    }));
    await days().insert(rows).run();
    expect(await days().orderBy("_id", "desc").run()).to.deep.equal(rows);
  });

  it("answers no _id for a row a trigger left out", async () => {
    const kept = await own.make("w_kept", "id TEXT PRIMARY KEY, label TEXT", {
      id: "string",
      label: "string",
    });
    await own.run(
      "CREATE TRIGGER sales.w_kept_skip BEFORE INSERT ON w_kept WHEN NEW.label = 'skip' BEGIN SELECT RAISE(IGNORE); END",
    );
    const rows = [
      { id: "a", label: "keep" },
      { id: "b", label: "skip" },
      { id: "c", label: "keep" },
    ];
    expect(await kept().insert(rows).run()).to.deep.equal(["a", "c"]);
    expect(
      await kept().insert(rows, { conflict: "update" }).run(),
    ).to.deep.equal(["a", "c"]);
  });
});
