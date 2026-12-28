import { DatabaseSync } from "node:sqlite";
import { expect } from "chai";

import { ClientRow } from "../../driver";
import { CAPTURE } from "../../dialect/sqlite/capture";
import { SPELLING } from "../../dialect/sqlite/spelling";
import { type Sql, sql } from "../../statement";
import { Bind } from "../bind";

declare module "node:sqlite" {
  interface DatabaseSync {
    /** Node.js 24 has it, and the installed types do not yet. */
    setAuthorizer(allow: () => number): void;
  }
}

/** SQLite's own code for an action an authorizer lets through. */
const SQLITE_OK = 0;
const LOG_ID = "log";
const RUNS = 3;

const REQUEST = {
  table: { table: "shop__orders" },
  instance: "eu",
  limit: 10,
  intervalMs: 100,
  alias: "ev",
  old: sql`NULL`,
  new: sql`NULL`,
};

describe("a change feed's poll on SQLite", () => {
  it("is compiled once, however often it runs", () => {
    const database = new DatabaseSync(":memory:");
    const prepared = (statement: Sql) => {
      const { sql: text, args } = Bind(statement, SPELLING);
      const ready = database.prepare(text);
      return () => ready.all(...args);
    };
    try {
      for (const statement of CAPTURE.bootstrap(LOG_ID)) {
        prepared(statement)();
      }
      const [opened] = prepared(CAPTURE.opening)();
      const position = CAPTURE.position(new ClientRow(opened));
      let compiled = 0;
      database.setAuthorizer(() => {
        compiled += 1;
        return SQLITE_OK;
      });
      const poll = prepared(position.poll(REQUEST));
      poll();
      expect(compiled, "the authorizer is asked as it compiles").to.be.above(0);
      compiled = 0;
      for (let run = 0; run < RUNS; run += 1) {
        poll();
      }
      expect(compiled).to.equal(0);
    } finally {
      database.close();
    }
  });
});
