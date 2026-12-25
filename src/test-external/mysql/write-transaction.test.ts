import { expect } from "chai";
import {
  type Connection,
  type RowDataPacket,
  createConnection,
} from "mysql2/promise";
import type { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions } from "../../config";
import { Connect } from "../../connection";
import { sql } from "../../statement";
import { Pause } from "../../test/watch";
import {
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
