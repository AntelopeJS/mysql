import { expect } from "chai";

import { sql } from "../statement";
import { Read } from "../connection";
import { OnPostgres } from "../test/native-sql";
import { IsReaperRunning } from "../implementations/database/reaper";

describe("an external instance at startup", () => {
  it("starts no reaper, since it keeps no change log on the client's database", () => {
    expect(IsReaperRunning()).to.equal(false);
  });

  it("creates no bookkeeping table or schema in the client's database", async () => {
    const rows = await Read(
      OnPostgres()
        ? sql`SELECT COUNT(*) AS tables FROM pg_namespace WHERE nspname LIKE '\\_\\_antelope%'`
        : sql`SELECT COUNT(*) AS tables FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE '\\_\\_antelope%'`,
    );
    expect(rows.map((row) => Number(row.get("tables")))).to.deep.equal([0]);
  });
});
