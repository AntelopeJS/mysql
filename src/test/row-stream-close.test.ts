import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";

import { type Sql, sql } from "../statement";
import { Read } from "../connection";
import { OpenStream } from "../implementations/database/cursors";
import { CaptureWarnings } from "./logs";
import { OnSqlServer } from "./native-sql";

/** Long enough for the driver to answer whatever the closed statement left in flight. */
const SETTLE_MS = 300;

const STATEMENTS: ReadonlyArray<readonly [string, () => Sql]> = [
  ["reads only columns", () => sql`SELECT 1 AS one`],
  [
    "calls a JSON function",
    () =>
      OnSqlServer()
        ? sql`SELECT JSON_QUERY('[1]') AS j`
        : sql`SELECT JSON_ARRAY(1) AS j`,
  ],
];

describe("a cursor's stream closed before its first read", function () {
  this.timeout(30_000);

  for (const [name, statement] of STATEMENTS) {
    it(`logs no failed connection where the statement ${name}`, async () => {
      const warnings = await CaptureWarnings(async () => {
        const source = await OpenStream(statement(), 10);
        await source.close();
        await delay(SETTLE_MS);
      });
      const [after] = await Read(sql`SELECT 1 AS one`);
      expect({ warnings, after: Number(after?.get("one")) }).to.deep.equal({
        warnings: [],
        after: 1,
      });
    });
  }
});
