import { rmSync } from "node:fs";
import path from "node:path";
import { expect } from "chai";

import { GetOptions } from "../config";
import { ident, sql } from "../statement";
import { ConvergingProcess } from "./converging-process";
import { OnPostgres, OnSqlite } from "./native-sql";
import { IsInMemory } from "./sqlite/file";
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

/** The files SQLite keeps beside a database in WAL mode. */
const SUFFIXES = ["", "-wal", "-shm"];

/** The URL of the database the processes start on, beside the one under test. */
function DatabaseUrl(): string {
  const url = new URL(GetOptions().url);
  if (OnSqlite()) {
    return `sqlite:${path.join(path.dirname(url.pathname), `${DATABASE}.db`)}`;
  }
  url.pathname = `/${DATABASE}`;
  return url.toString();
}

async function CreateDatabase(): Promise<void> {
  if (!OnSqlite()) {
    await Run(sql`CREATE DATABASE ${ident(DATABASE)}`);
  }
}

async function DropDatabase(): Promise<void> {
  if (OnSqlite()) {
    const { pathname } = new URL(DatabaseUrl());
    for (const suffix of SUFFIXES) {
      rmSync(pathname + suffix, { force: true });
    }
    return;
  }
  const force = OnPostgres() ? sql` WITH (FORCE)` : sql``;
  await Run(sql`DROP DATABASE IF EXISTS ${ident(DATABASE)}${force}`);
}

describe("processes that start at the same moment", () => {
  before(function () {
    if (OnSqlite() && IsInMemory()) {
      this.skip();
    }
  });

  after(DropDatabase);

  it("all start, on a new database and on one that already has the functions", async function () {
    this.timeout(TIMEOUT_MS);
    const started = Array.from({ length: PROCESSES }, () => "converged");
    await DropDatabase();
    await CreateDatabase();
    for (let round = 0; round < ROUNDS; round++) {
      expect(await StartTogether(DatabaseUrl())).to.deep.equal(started);
    }
  });
});
