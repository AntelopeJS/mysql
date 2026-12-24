import { expect } from "chai";

import { sql } from "../statement";
import { Read } from "../connection";
import { PerFamily } from "../test/native-sql";
import { IsReaperRunning } from "../implementations/database/reaper";

describe("an external instance at startup", () => {
  it("starts no reaper, since it keeps no change log on the client's database", () => {
    expect(IsReaperRunning()).to.equal(false);
  });

  it("creates no bookkeeping table or schema in the client's database", async () => {
    const rows = await Read(
      PerFamily({
        mysql: sql`SELECT COUNT(*) AS tables FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE '\\_\\_antelope%'`,
        postgres: sql`SELECT COUNT(*) AS tables FROM pg_namespace WHERE nspname LIKE '\\_\\_antelope%'`,
        sqlite: sql`SELECT COUNT(*) AS tables FROM pragma_table_list WHERE name LIKE '\\_\\_antelope%' ESCAPE '\\'`,
        sqlserver: sql`SELECT COUNT(*) AS tables FROM sys.objects WHERE name LIKE '[_][_]antelope%'`,
      }),
    );
    expect(rows.map((row) => Number(row.get("tables")))).to.deep.equal([0]);
  });
});
