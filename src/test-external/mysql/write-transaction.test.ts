import assert from "node:assert";
import { expect } from "chai";
import {
  type Connection,
  type RowDataPacket,
  createConnection,
} from "mysql2/promise";
import type { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions } from "../../config";
import { Connect, GetDialect } from "../../connection";
import { sql } from "../../statement";
import { Pause } from "../../test/watch";
import { Received } from "../received";
import {
  Native,
  NativeCount,
  NativeWrite,
  RegisterSales,
  type SalesTables,
} from "../sales";

const ROW = sql`INSERT INTO sales.w_accounts (code, raw) VALUES ('txA', '{"k": "0"}')`;

const CLEAR = sql`DELETE FROM sales.w_accounts WHERE code LIKE 'tx%'`;

/** Over one lock wait of a second, and under three of them, which retries would take. */
const ONE_LOCK_WAIT_MS = 2_500;

/** A row of a global's value, read through the one column it names. */
interface GlobalRow extends RowDataPacket {
  readonly value: string | number;
}

let sales: Schema<SalesTables>;

/**
 * Resolves once a transaction of the server waits for a lock. It asks no more often than every
 * 150 ms, which is longer than InnoDB keeps the snapshot it answers `INNODB_TRX` from.
 */
async function UntilLockWait(admin: Connection | undefined): Promise<void> {
  const waits = async () => {
    const [rows] = (await admin?.query<RowDataPacket[]>(
      "SELECT 1 FROM information_schema.INNODB_TRX WHERE trx_state = 'LOCK WAIT'",
    )) ?? [[]];
    return rows.length > 0;
  };
  while (!(await waits())) {
    await Pause(150);
  }
}

/** Opens the pool again, so each connection starts from the server's current globals. */
async function Reconnect(): Promise<void> {
  const { url, catalog } = GetOptions();
  await Connect({ mode: "external", url, catalog });
}

function Accounts() {
  return sales
    .instance()
    .table("w_accounts")
    .filter((row) => row.key("code").eq("txA"));
}

/**
 * Sets the server's global `name` to `value` for the tests of the enclosing suite, on the admin
 * connection of `MYSQL_TEST_URL`, and sets it back after them. The suite is skipped without it.
 */
function WithGlobal(name: string, value: string | number): void {
  let admin: Connection | undefined;
  let saved: string | number | undefined;

  before(async function () {
    const url = process.env.MYSQL_TEST_URL;
    if (!url) {
      this.skip();
    }
    sales = await RegisterSales();
    admin = await createConnection(url);
    const [[row]] = await admin.query<GlobalRow[]>(
      `SELECT @@GLOBAL.${name} AS value`,
    );
    saved = row.value;
    await admin.query(`SET GLOBAL ${name} = ?`, [value]);
    await Reconnect();
  });

  beforeEach(async () => {
    await NativeWrite(CLEAR);
    await NativeWrite(ROW);
  });

  after(async () => {
    try {
      if (admin && saved !== undefined) {
        await admin.query(`SET GLOBAL ${name} = ?`, [saved]);
        await Reconnect();
        await NativeWrite(CLEAR);
      }
    } finally {
      await admin?.end();
    }
  });
}

describe("an external write where the server logs statements", function () {
  this.timeout(60_000);
  WithGlobal("binlog_format", "STATEMENT");

  it("updates and deletes as with any binary log format", async () => {
    const updated = await Accounts()
      .update({ raw: { k: "1" } })
      .run();
    const deleted = await Accounts().delete().run();
    expect({ updated, deleted }).to.deep.equal({ updated: 1, deleted: 1 });
  });

  it("refuses an insert with an error that names binlog_format and the formats it takes", async () => {
    const refusal = await sales
      .instance()
      .table("w_accounts")
      .insert({ code: "txB", raw: { k: "0" } })
      .run()
      .then(
        () => "inserted",
        (err: unknown) => (err instanceof Error ? err.message : String(err)),
      );
    expect({
      setting: refusal.includes("binlog_format"),
      remedy: refusal.includes("ROW or MIXED"),
    }).to.deep.equal({ setting: true, remedy: true });
  });
});

describe("an external insert that another transaction deadlocks", function () {
  this.timeout(60_000);
  let admin: Connection | undefined;

  before(async function () {
    const url = process.env.MYSQL_TEST_URL;
    if (!url) {
      this.skip();
    }
    sales = await RegisterSales();
    admin = await createConnection(url);
    await NativeWrite(CLEAR);
  });

  after(async () => {
    await NativeWrite(CLEAR);
    await admin?.end();
  });

  it("runs again, and stores each document once, past a holder that changed more rows", async () => {
    const holder = await createConnection(GetOptions().url);
    const take = (code: string) =>
      holder.query("INSERT INTO sales.w_accounts (code) VALUES (?)", [code]);
    try {
      await holder.query("START TRANSACTION");
      for (const code of ["txH1", "txH2", "txH3", "txH4", "txH5", "txD2"]) {
        await take(code);
      }
      const inserted = sales
        .instance()
        .table("w_accounts")
        .insert([{ code: "txD1" }, { code: "txD2" }])
        .run();
      void inserted.catch(() => {});
      await UntilLockWait(admin);
      await take("txD1");
      await holder.query("ROLLBACK");
      expect(await inserted).to.have.length(2);
      expect(
        await NativeCount(
          sql`SELECT COUNT(*) FROM sales.w_accounts WHERE code LIKE 'tx%'`,
        ),
      ).to.equal(2);
    } finally {
      await holder.end();
    }
  });
});

describe("an external insert where the server steps the keys it generates", function () {
  this.timeout(60_000);
  WithGlobal("auto_increment_increment", 7);

  it("answers the key of each document of a batch, in the statements of an insert of one", async () => {
    const table = () => sales.instance().table("w_accounts");
    const one = await Received(() => table().insert({ code: "tx0" }).run());
    const several = await Received(() =>
      table()
        .insert(["tx3", "tx1", "tx2"].map((code) => ({ code })))
        .run(),
    );
    expect(several.sets).to.have.length(one.sets.length);
    const held = await Native(
      sql`SELECT id FROM sales.w_accounts WHERE code IN ('tx1', 'tx2', 'tx3') ORDER BY FIELD(code, 'tx3', 'tx1', 'tx2')`,
    );
    expect(several.answer).to.deep.equal(held.map(({ id }) => String(id)));
    const [first, second] = several.answer.map(Number);
    expect(second - first).to.equal(7);
  });
});

/** Seeds two hundred accounts last written in 2020, enough for the server to read a selection first. */
const AGED = sql`INSERT INTO sales.w_accounts (code, at) WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200) SELECT CONCAT('tx', i), '2020-01-01' FROM n`;

describe("an external replace where the server reads the selected rows first", function () {
  this.timeout(60_000);
  before(function () {
    if (GetDialect().id !== "mysql") {
      this.skip();
    }
  });
  WithGlobal(
    "optimizer_switch",
    "firstmatch=off,loosescan=off,duplicateweedout=off",
  );

  const table = () => sales.instance().table("w_accounts");
  const byCode = () => table().filter((row) => row.key("code").eq("tx7"));
  const written = () =>
    NativeCount(
      sql`SELECT COUNT(*) FROM sales.w_accounts WHERE code = 'tx7' AND at > '2021-01-01'`,
    );

  beforeEach(() => NativeWrite(AGED));

  it("writes the computed default of a row it gets by key", async () => {
    const [account] = await byCode().run();
    assert(account._id);
    const byKey = table().get(account._id);
    expect(await byKey.replace({ code: "tx7", email: "a@b.c" }).run()).to.equal(
      1,
    );
    expect(await written()).to.equal(1);
  });

  it("writes the computed default of the rows it filters", async () => {
    expect(
      await byCode().replace({ code: "tx7", email: "a@b.c" }).run(),
    ).to.equal(1);
    expect(await written()).to.equal(1);
  });
});

describe("an external update of a row another transaction holds", function () {
  this.timeout(60_000);
  WithGlobal("innodb_lock_wait_timeout", 1);

  it("is refused after one lock wait", async () => {
    const holder = await createConnection(GetOptions().url);
    try {
      await holder.query("START TRANSACTION");
      await holder.query(
        "SELECT code FROM sales.w_accounts WHERE code = 'txA' FOR UPDATE",
      );
      const started = Date.now();
      const refusal = await Accounts()
        .update({ raw: { k: "2" } })
        .run()
        .then(
          () => "updated",
          (err: unknown) => String(err),
        );
      expect({
        lockWait: /Lock wait timeout/.test(refusal),
        once: Date.now() - started < ONE_LOCK_WAIT_MS,
      }).to.deep.equal({ lockWait: true, once: true });
    } finally {
      await holder.query("ROLLBACK");
      await holder.end();
    }
  });
});
