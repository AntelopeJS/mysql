import { expect } from "chai";
import {
  CROSS_INSTANCE,
  type Schema,
} from "@antelopejs/interface-database/schema";

import { type Sql, ident, sql } from "../statement";
import { NativeSql, OnMysql, PerFamily, Quoted } from "../test/native-sql";
import {
  Native,
  NativeCount,
  RegisterSales,
  type SalesRow,
  type SalesTables,
} from "./sales";

const PARIS = "Europe/Paris";

/** The day in Paris, before the end of March, of a naive moment read as UTC: `YYYYMMDD`. */
function ParisDay(moment: Sql): Sql {
  return PerFamily({
    mysql: sql`DATE_FORMAT(CONVERT_TZ(${moment}, '+00:00', '+01:00'), '%Y%m%d')`,
    postgres: sql`to_char(${moment} + interval '1 hour', 'YYYYMMDD')`,
    sqlite: sql`strftime('%Y%m%d', ${moment}, '+1 hour')`,
    sqlserver: sql`CONVERT(nvarchar(8), DATEADD(hour, 1, ${moment}), 112)`,
  });
}

let sales: Schema<SalesTables>;

function Accounts() {
  return sales.instance().table("accounts");
}

function Contacts() {
  return sales.instance().table("contacts");
}

function Day(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

function NextDay(iso: string): Date {
  return new Date(Day(iso).getTime() + 86_400_000);
}

describe("listing an external relation as a TableView does", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
  });

  it("lists with an enum filter, a (?i) search, a sort and a page, as a TableView does", async () => {
    const rows = await Accounts()
      .orderBy("name", "desc")
      .filter((row) => row.key("status").eq("active"))
      .filter((row) => row.key("name").match("(?i)acct 1"))
      .slice(0, 5)
      .pluck("_internal", "_id", "name", "status")
      .run();
    const { text, matches, first } = NativeSql();
    const expected = await Native(
      sql`SELECT ${text(sql`id`)} AS _id, name, ${text(sql`status`)} AS status FROM sales.accounts
       WHERE status = 'active' AND ${matches(sql`name`, "acct 1")} ORDER BY name DESC ${first(5)}`,
    );
    expect(rows).to.deep.equal(expected);
  });

  it("counts the same filtered rows, as a TableView's total does", async () => {
    const total = await Accounts()
      .filter((row) => row.key("status").eq("active"))
      .filter((row) => row.key("name").match("(?i)acct 1"))
      .count()
      .run();
    expect(total).to.equal(
      await NativeCount(
        sql`SELECT COUNT(*) FROM sales.accounts WHERE status = 'active' AND ${NativeSql().matches(sql`name`, "acct 1")}`,
      ),
    );
  });

  it("filters an integer and a decimal column by the numbers the DMS parses", async () => {
    const total = await Accounts()
      .filter((row) => row.key("score").gt(97))
      .filter((row) => row.key("revenue").ge(267000))
      .count()
      .run();
    expect(total).to.equal(
      await NativeCount(
        sql`SELECT COUNT(*) FROM sales.accounts WHERE score > 97 AND revenue >= 267000`,
      ),
    );
    expect(total).to.be.greaterThan(0);
  });

  for (const [table, column] of [
    ["accounts", "created_at"],
    ["accounts", "signed_on"],
    ["contacts", "created_at"],
  ]) {
    it(`answers a date filter 'is' on ${table}.${column} as that UTC day`, async () => {
      const day = "2026-03-02";
      const total = await sales
        .instance()
        .table(table)
        .filter((row) =>
          row
            .key(column)
            .ge(Day(day))
            .and(row.key(column).lt(NextDay(day))),
        )
        .count()
        .run();
      const { naive, midnight, nextMidnight } = NativeSql();
      const native = naive(ident(column));
      expect(total).to.equal(
        await NativeCount(
          sql`SELECT COUNT(*) FROM ${ident("sales")}.${ident(table)}
           WHERE ${native} >= ${midnight(day)} AND ${native} < ${nextMidnight(day)}`,
        ),
      );
      expect(total).to.be.greaterThan(0);
    });
  }

  it("matches a date column by its ISO rendering on every engine but MySQL and MariaDB", async () => {
    const total = await Accounts()
      .filter((row) => row.key("created_at").match("(?i)2026-01-02T0"))
      .count()
      .run();
    expect(total).to.equal(OnMysql() ? 0 : 10);
  });

  it("searches enum and uuid columns through their text", async () => {
    const { text, matches } = NativeSql();
    const total = await Accounts()
      .filter((row) =>
        row
          .key("status")
          .match("(?i)CHURN")
          .or(row.key("external_ref").match("(?i)^0")),
      )
      .count()
      .run();
    expect(total).to.equal(
      await NativeCount(
        sql`SELECT COUNT(*) FROM sales.accounts WHERE ${matches(text(sql`status`), "churn")} OR ${matches(text(sql`external_ref`), "^0")}`,
      ),
    );
  });
});

describe("reading an external row by key", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
  });

  it("gets a row by its bigint key as a string _id, with exact bigints and true instants", async () => {
    const row = await Accounts()
      .get("42")
      .pluck("_id", "id", "big_counter", "signed_on", "last_seen")
      .run();
    expect(row).to.deep.equal({
      _id: "42",
      id: "42",
      big_counter: "9007199254741035",
      signed_on: new Date("2026-02-12T00:00:00.000Z"),
      last_seen: new Date("2026-01-01T00:42:00.000Z"),
    });
  });

  it("decodes dates the same whatever the Node process's time zone", async () => {
    const original = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const row = await Accounts()
        .get("42")
        .pluck("signed_on", "last_seen")
        .run();
      expect(row).to.deep.equal({
        signed_on: new Date("2026-02-12T00:00:00.000Z"),
        last_seen: new Date("2026-01-01T00:42:00.000Z"),
      });
    } finally {
      if (original === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = original;
      }
    }
  });

  it("reads a whole row in row mode with _id first and every declared field", async () => {
    const row = await Accounts().get("7").run();
    expect(Object.keys(row)[0]).to.equal("_id");
    expect(row).to.include({
      _id: "7",
      id: "7",
      name: "Acct 7",
      status: "active",
      active: false,
      revenue: 93.59,
    });
    expect(row.tags).to.deep.equal(["t2"]);
    expect(row.meta).to.deep.equal({ k: 7 });
  });

  it("answers getAll by _id with the rows whose key matches, and nothing for a key that cannot", async () => {
    const [known] = await Native(
      sql`SELECT ${NativeSql().text(sql`contact_id`)} AS id FROM sales.contacts ORDER BY first_name ${NativeSql().first(1)}`,
    );
    const rows = await Contacts()
      .getAll([String(known.id), "not-a-uuid"], "_id")
      .run();
    expect(rows.map((row) => row._id)).to.deep.equal([
      String(known.id).toLowerCase(),
    ]);
  });
});

describe("reading across external relations", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
  });

  it("resolves a foreign field: lookup from a bigint foreign key to the account's _id", async () => {
    const rows = await Contacts()
      .orderBy("first_name", "asc")
      .slice(0, 3)
      .lookup(Accounts().pluck("_internal", "_id", "name"), "account_id", "_id")
      .pluck("first_name", "account_id")
      .run();
    const expected = await Native(
      sql`SELECT c.first_name, ${NativeSql().text(sql`a.id`)} AS id, a.name FROM sales.contacts c
       JOIN sales.accounts a ON a.id = c.account_id ORDER BY c.first_name ${NativeSql().first(3)}`,
    );
    expect(rows).to.deep.equal(
      expected.map((row) => ({
        first_name: row.first_name,
        account_id: { _id: row.id, name: row.name },
      })),
    );
  });

  it("buckets a builder series by day in Europe/Paris over a naive moment read as UTC", async () => {
    const series = await Contacts()
      .filter((row) =>
        row.key("created_at").ge(new Date("2026-03-01T00:00:00Z")),
      )
      .map((row) => ({
        bucket: row
          .key("created_at")
          .year(PARIS)
          .mul(100)
          .add(row.key("created_at").month(PARIS))
          .mul(100)
          .add(row.key("created_at").day(PARIS)),
      }))
      .group("bucket", (rows, group) => ({ x: group, y: rows.count() }))
      .orderBy("x", "asc")
      .slice(0, 3)
      .run();
    const expected = await Native(
      sql`SELECT ${ParisDay(sql`created_at`)} AS x, COUNT(*) AS y
       FROM sales.contacts GROUP BY ${ParisDay(sql`created_at`)} ORDER BY 1 ${NativeSql().first(3)}`,
    );
    expect(series).to.deep.equal(
      expected.map((bucket) => ({ x: Number(bucket.x), y: Number(bucket.y) })),
    );
  });

  it("adds up a group's distinct decimals exactly, as the server's SUM(DISTINCT) does", async () => {
    const groups = await Accounts()
      .group("status", (rows, status) => ({
        status,
        total: rows.distinct("revenue").sum(),
      }))
      .run();
    const expected = await Native(
      sql`SELECT status, SUM(DISTINCT revenue) AS total FROM sales.accounts GROUP BY status`,
    );
    expect(
      Object.fromEntries(groups.map((group) => [group.status, group.total])),
    ).to.deep.equal(
      Object.fromEntries(
        expected.map((row) => [String(row.status), Number(row.total ?? 0)]),
      ),
    );
  });

  it("reads an undeclared key, such as the _internal data-api plucks, as absent", async () => {
    const row = await Accounts().get("1").pluck("_internal", "name").run();
    expect(row).to.deep.equal({ name: "Acct 1" });
    const total = await Accounts()
      .filter((row) => row.key("nickname").eq("x"))
      .count()
      .run();
    expect(total).to.equal(0);
  });
});

describe("the _id of relations without a single-column primary key", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
  });

  it("answers a composite key's _id as its parts, and gets the row back by it", async () => {
    const [first] = await sales
      .instance()
      .table("order_lines")
      .orderBy("_id")
      .slice(0, 1)
      .run();
    expect(first._id).to.equal('["0", "1"]');
    const again = await sales
      .instance()
      .table("order_lines")
      .get(String(first._id))
      .run();
    expect(again).to.deep.equal(first);
  });

  it("answers _id from the unique index of a table without a primary key", async () => {
    const row = await sales
      .instance()
      .table("events")
      .orderBy("at")
      .nth(0)
      .run();
    if (row === null) throw new Error("the relation answered no row");
    expect(row._id).to.equal(row.event_ref);
  });

  for (const relation of ["raw_log", "big_accounts", "daily_signups"]) {
    it(`counts ${relation}, which has no key, and its rows answer no _id`, async () => {
      const table = sales.instance().table(relation);
      expect(await table.count().run()).to.equal(
        await NativeCount(
          sql`SELECT COUNT(*) FROM ${ident("sales")}.${ident(relation)}`,
        ),
      );
      const [row] = await table.slice(0, 1).run();
      expect(row).to.not.have.property("_id");
    });
  }
});

describe("a left join onto a relation with no key", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
  });

  const relation = () => sales.instance().table("big_accounts");
  const wholeRow = (row: SalesRow | null | undefined) =>
    row && { id: row.id, account_name: row.account_name };

  async function AccountsBesideTheirBigOne() {
    const rows = await Native(
      sql`SELECT ${NativeSql().text(sql`a.id`)} AS id, b.account_name FROM sales.accounts a
       LEFT JOIN sales.big_accounts b ON b.id = a.id WHERE a.id <= 200 ORDER BY a.id`,
    );
    expect(new Set(rows.map((row) => row.account_name === null)).size).to.equal(
      2,
    );
    return rows.map(({ id, account_name }) => ({
      id,
      big: account_name === null ? null : { id, account_name },
      isMissing: account_name === null,
    }));
  }

  it("answers the matched row, and null where no row matched", async () => {
    const rows = await Accounts()
      .orderBy("_id")
      .slice(0, 200)
      .join(
        relation(),
        (account, big) => account.key("id").eq(big.key("id")),
        (account, big) => ({
          id: account.key("id"),
          big,
          name: big.default({ account_name: "none" }).key("account_name"),
        }),
      )
      .run();
    expect(
      rows
        .map(({ id, big, name }) => ({
          id,
          big: wholeRow(big) ?? null,
          isMissing: name === "none",
        }))
        .sort((left, right) => Number(left.id) - Number(right.id)),
    ).to.deep.equal(await AccountsBesideTheirBigOne());
  });

  it("answers them where the relation reads the row of a query around the join", async () => {
    const rows = await Accounts()
      .orderBy("_id")
      .slice(0, 200)
      .map((account) => ({
        id: account.key("id"),
        joined: Accounts()
          .filter((own) => own.key("_id").eq(account.key("_id")))
          .join(
            relation().filter((big) => big.key("id").eq(account.key("id"))),
            (own, big) => own.key("id").eq(big.key("id")),
            (_own, big) => ({ big }),
          ),
      }))
      .run();
    expect(
      rows.map(({ id, joined: [{ big }] }) => ({
        id,
        big: wholeRow(big) ?? null,
        isMissing: !big,
      })),
    ).to.deep.equal(await AccountsBesideTheirBigOne());
  });
});

describe("instances over an external relation", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
  });

  it("reads every row through CROSS_INSTANCE, since an external relation has no instances", async () => {
    expect(
      await sales.instance(CROSS_INSTANCE).table("accounts").count().run(),
    ).to.equal(20000);
  });

  it("refuses a named instance rather than answer rows nobody scoped to it", async () => {
    let refusal: Error | undefined;
    try {
      await sales.instance("tenant-1").table("accounts").count().run();
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      refusal = err;
    }
    expect(refusal?.message)
      .to.contain(Quoted("sales", "accounts"))
      .and.to.contain("tenant-1");
  });
});
