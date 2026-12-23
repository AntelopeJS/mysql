import { expect } from "chai";

import { GetOptions } from "../config";
import { ident, sql } from "../statement";
import { ConvergingProcess } from "./converging-process";
import { OnPostgres } from "./native-sql";
import { Run } from "./tables";

const DATABASE = "antelopejs_started_together";
const PROCESSES = 8;
const ROUNDS = 3;
const TIMEOUT_MS = 60_000;

/** Starts the adapter in several processes, which connect once all of them have loaded. */
async function StartTogether(url: string): Promise<string[]> {
  const children = Array.from(
    { length: PROCESSES },
    () => new ConvergingProcess(),
  );
  await Promise.all(children.map((child) => child.ready()));
  for (const child of children) {
    child.start({
      options: { url },
      schemaId: "started_together",
      definition: {
        items: { fields: { sku: "string" }, indexes: { sku: {} } },
      },
    });
  }
  return Promise.all(children.map((child) => child.ended()));
}

function DropDatabase(): Promise<void> {
  const force = OnPostgres() ? sql` WITH (FORCE)` : sql``;
  return Run(sql`DROP DATABASE IF EXISTS ${ident(DATABASE)}${force}`);
}

describe("processes that start at the same moment", () => {
  after(DropDatabase);

  it("all start, on a new database and on one that already has the functions", async function () {
    this.timeout(TIMEOUT_MS);
    const url = new URL(GetOptions().url);
    url.pathname = `/${DATABASE}`;
    const started = Array.from({ length: PROCESSES }, () => "converged");
    await DropDatabase();
    await Run(sql`CREATE DATABASE ${ident(DATABASE)}`);
    for (let round = 0; round < ROUNDS; round++) {
      expect(await StartTogether(url.toString())).to.deep.equal(started);
    }
  });
});
