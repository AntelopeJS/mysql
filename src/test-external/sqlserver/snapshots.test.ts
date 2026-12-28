import { setTimeout as pause } from "node:timers/promises";
import { expect } from "chai";

import { GetOptions } from "../../config";
import { Connect, Read } from "../../connection";
import { sql } from "../../statement";
import { RunAsOwner } from "./owner";

/** `sys.databases` while the setting waits for the transactions that were open before it. */
const TURNING_ON = 3;

/** Has the module connect anew, which reads what the database is. */
async function Reopened(): Promise<void> {
  const { url, catalog } = GetOptions();
  await Connect({ mode: "external", url, catalog });
}

async function SnapshotState(): Promise<number> {
  const [row] = await Read(
    sql`SELECT snapshot_isolation_state AS state FROM sys.databases WHERE database_id = DB_ID()`,
  );
  return Number(row.get("state"));
}

describe("an external database of SQL Server whose owner turns snapshots on", function () {
  this.timeout(60_000);

  after(async () => {
    await RunAsOwner("ALTER DATABASE CURRENT SET ALLOW_SNAPSHOT_ISOLATION OFF");
    await Reopened();
  });

  it("is read by a module that connects while an open transaction holds the setting off", async () => {
    const holding = RunAsOwner(
      "BEGIN TRANSACTION; UPDATE sales.w_lines SET qty = qty; INSERT INTO sales.w_lines VALUES (900, 900, 1); WAITFOR DELAY '00:00:04'; ROLLBACK",
    );
    await pause(500);
    const turning = RunAsOwner(
      "ALTER DATABASE CURRENT SET ALLOW_SNAPSHOT_ISOLATION ON",
    );
    while ((await SnapshotState()) !== TURNING_ON) {
      await pause(50);
    }
    await Reopened();
    const [row] = await Read(sql`SELECT COUNT(*) AS n FROM sales.w_accounts`);
    expect(Number(row.get("n"))).to.equal(0);
    expect(await SnapshotState()).to.equal(TURNING_ON);
    await Promise.all([holding, turning]);
  });
});
