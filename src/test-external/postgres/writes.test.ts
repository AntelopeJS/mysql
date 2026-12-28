import { expect } from "chai";
import type { Schema } from "@antelopejs/interface-database/schema";

import { param, sql } from "../../statement";
import { CompeteFor } from "../../test/compete";
import { OwnTables } from "../own-table";
import { Failure, Reset, WriteFailure } from "../writes-fixture";
import {
  Native,
  NativeCount,
  RegisterSales,
  type SalesRow as Row,
  type SalesTables,
} from "../sales";

let sales: Schema<SalesTables>;

function Table(tableId: string) {
  return sales.instance().table(tableId);
}

describe("inserting into an external relation of PostgreSQL", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
    await Reset();
  });

  after(Reset);

  it("answers a key the database generates by default, and a list then shows the row under it", async () => {
    const [account] = await Table("w_accounts").insert({ code: "d2" }).run();
    const [sku] = await Table("w_items")
      .insert({ account_id: account, qty: 3 })
      .run();
    expect(sku).to.match(/^[0-9a-f-]{36}$/);
    const listed = await Table("w_items")
      .filter((row) => row.key("account_id").eq(account))
      .run();
    expect(listed.map((row) => row._id)).to.deep.equal([sku]);
  });

  for (const [description, document, named] of [
    ["a value for an identity ALWAYS key", { id: "5", code: "x5" }, "identity"],
    ["a value for an array column", { code: "x7", tags: ["t"] }, "read-only"],
  ] satisfies [string, Row, string][]) {
    it(`refuses ${description}, writing nothing`, async () => {
      const failure = await Failure(async () => {
        await Table("w_accounts").insert(document).run();
      });
      expect(failure.message).to.contain(named);
      expect(
        await NativeCount(
          sql`SELECT COUNT(*) FROM sales.w_accounts WHERE code = ${param(String(document.code))}`,
        ),
      ).to.equal(0);
    });
  }
});

describe("a change of an external row that others reference", function () {
  this.timeout(30_000);
  const own = OwnTables();
  before(() => own.setup());
  after(() => own.teardown());

  for (const [action, table] of [
    ["NO ACTION", "r_checked"],
    ["RESTRICT", "r_restricted"],
  ]) {
    it(`is refused as referenced where the key says ${action}`, async () => {
      const owners = await own.make(
        table,
        "id int PRIMARY KEY, code int UNIQUE",
        { id: "number", code: "number" },
      );
      await own.run(
        `CREATE TABLE sales.r_items (code int CONSTRAINT r_items_code REFERENCES sales.${table} (code) ON DELETE ${action} ON UPDATE ${action})`,
        `INSERT INTO sales.${table} VALUES (1, 10)`,
        "INSERT INTO sales.r_items VALUES (10)",
      );
      try {
        const changes = {
          delete: () => owners().get("1").delete().run(),
          update: () => owners().get("1").update({ code: 11 }).run(),
        };
        for (const [change, run] of Object.entries(changes)) {
          const failure = await WriteFailure(async () => {
            await run();
          });
          expect(failure, change).to.include({
            kind: "referenced",
            constraint: "r_items_code",
          });
        }
      } finally {
        await own.run("DROP TABLE sales.r_items");
      }
    });
  }
});

describe("grouping the mapped rows of an external relation", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
    await Reset();
  });

  after(Reset);

  it("keeps apart the spellings of a citext column that a mapped group reads", async () => {
    await Table("w_accounts")
      .insert([
        { code: "c1", email: "Ann@x.io" },
        { code: "c2", email: "ann@x.io" },
      ])
      .run();
    const emails = await Table("w_accounts")
      .filter((row) => row.key("code").match("^c[12]$"))
      .map((row) => ({ email: row.key("email") }))
      .group("email", (_rows, email) => email)
      .run();
    expect(emails).to.have.members(["Ann@x.io", "ann@x.io"]);
  });
});

describe("writes of an external relation that wait for a row another transaction changes", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
  });

  beforeEach(async () => {
    await Reset();
    await Table("w_lines")
      .insert([
        { _id: '["1", "1"]', qty: 4 },
        { _id: '["1", "2"]', qty: 4 },
      ])
      .run();
  });

  after(Reset);

  const WAITING = "%w_lines%";
  const Lines = () => Table("w_lines");
  const Four = (rows: ReturnType<typeof Lines>) =>
    rows.filter((row) => row.key("qty").eq(4));
  const SELECTIONS = {
    "a filter": () => Four(Lines()),
    "a filter and a bound": () => Four(Lines()).slice(0, 2),
    "a bound and a filter": () => Four(Lines().slice(0, 2)),
    "a sort, a computed bound and a filter": () =>
      Four(Lines().orderBy("line_no").slice(0, Lines().count())),
  };
  const CHANGED = sql`UPDATE sales.w_lines SET qty = 5 WHERE line_no = 1`;
  const TOUCHED = sql`UPDATE sales.w_lines SET qty = 4 WHERE line_no = 1`;

  function StoredLines() {
    return Native(
      sql`SELECT line_no::text AS line, qty::text AS qty FROM sales.w_lines ORDER BY line_no`,
    );
  }

  for (const [selection, Rows] of Object.entries(SELECTIONS)) {
    it(`do not update a row that left ${selection}`, async () => {
      const update = Rows().update({ qty: 6 });
      expect(await CompeteFor(WAITING, CHANGED, update)).to.equal(1);
      expect(await StoredLines()).to.deep.equal([
        { line: "1", qty: "5" },
        { line: "2", qty: "6" },
      ]);
    });

    it(`do not replace a row that left ${selection}`, async () => {
      const replacement = Rows().replace({ qty: 6 });
      expect(await CompeteFor(WAITING, CHANGED, replacement)).to.equal(1);
      expect(await StoredLines()).to.deep.equal([
        { line: "1", qty: "5" },
        { line: "2", qty: "6" },
      ]);
    });

    it(`do not delete a row that left ${selection}`, async () => {
      const removal = Rows().delete();
      expect(await CompeteFor(WAITING, CHANGED, removal)).to.equal(1);
      expect(await StoredLines()).to.deep.equal([{ line: "1", qty: "5" }]);
    });

    it(`update a row that changed and still meets ${selection}`, async () => {
      const update = Rows().update({ qty: 6 });
      expect(await CompeteFor(WAITING, TOUCHED, update)).to.equal(2);
      expect(await StoredLines()).to.deep.equal([
        { line: "1", qty: "6" },
        { line: "2", qty: "6" },
      ]);
    });
  }

  it("write the rows the same query reads, though a bound has the key compared as text", async () => {
    await Lines()
      .insert([
        { _id: '["9", "1"]', qty: 4 },
        { _id: '["10", "1"]', qty: 4 },
      ])
      .run();
    const Before = () =>
      Lines()
        .slice(0, 10)
        .filter((row) => row.key("_id").lt('["9", "1"]'));
    const read = await Before().count().run();
    expect(read).to.equal(3);
    expect(await Before().update({ qty: 6 }).run()).to.equal(read);
  });
});

describe("an insert into a table whose trigger leaves rows out", function () {
  this.timeout(30_000);

  const own = OwnTables();
  before(() => own.setup());
  after(async () => {
    await own.teardown();
    await own.run("DROP FUNCTION sales.w_kept_skip");
  });

  it("answers the _id of each row stored, and nothing for the others", async () => {
    const kept = await own.make("w_kept", "id text PRIMARY KEY, label text", {
      id: "string",
      label: "string",
    });
    await own.run(
      "CREATE FUNCTION sales.w_kept_skip() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.label = 'skip' THEN RETURN NULL; END IF; RETURN NEW; END $$",
      "CREATE TRIGGER w_kept_skip BEFORE INSERT ON sales.w_kept FOR EACH ROW EXECUTE FUNCTION sales.w_kept_skip()",
    );
    const rows = [
      { id: "a", label: "keep" },
      { id: "b", label: "skip" },
      { id: "c", label: "keep" },
    ];
    expect(await kept().insert(rows).run()).to.deep.equal(["a", "c"]);
    const repeated = [...rows, { id: "c", label: "again" }];
    expect(
      await kept().insert(repeated, { conflict: "update" }).run(),
    ).to.deep.equal(["a", "c", "c"]);
  });
});
