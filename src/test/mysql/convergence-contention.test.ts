import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import {
  type Connection,
  type RowDataPacket,
  createConnection,
} from "mysql2/promise";

import {
  AcquireConnection,
  GetDialect,
  GetSchemaPrefix,
  Read,
} from "../../connection";
import { lit, sql } from "../../statement";
import { Bind } from "../bind";
import { GetOptions, type ResolvedOptions } from "../../config";
import { SchemaKey } from "../../implementations/database/registry";
import { ParseTable } from "../../implementations/database/fields";
import {
  BuildTablePlan,
  type TablePlan,
} from "../../implementations/database/plan";
import { PENDING } from "../../implementations/database/left-columns";
import { ConvergeTable } from "../../implementations/database/migrate-tables";
import { ConvergeIndexes } from "../../implementations/database/migrate-indexes";
import {
  type ConvergenceSession,
  LockName,
} from "../../implementations/database/locks";
import { Observe } from "../../implementations/database/observe";
import { Schemas, WaitForIndexes } from "../../implementations/database/schema";
import { EndSession } from "../native-sql";
import { Prepare, RegisterHere } from "../contention";
import { BEFORE, CONTENDED } from "../contention-schema";
import { PhysicalName, Reconnect, Run, Snapshot, StoredTable } from "../tables";
import { SettlesWithin } from "../watch";

function ContendedPlan(schemaId: string): TablePlan {
  return BuildTablePlan(
    schemaId,
    "items",
    CONTENDED.items,
    ParseTable(CONTENDED.items, `${schemaId}.items`, GetDialect().names),
    { prefix: GetSchemaPrefix(), dialect: GetDialect() },
  ).plan;
}

describe("a backfill whose connection the server ends", function () {
  this.timeout(60_000);

  it("fails with what ended it, not with the statement that then found the connection closed", async () => {
    const schemaId = "ended_backfill";
    await Prepare(schemaId);
    Schemas.unregister(schemaId);
    const plan = ContendedPlan(schemaId);
    const session = await AcquireConnection();
    const ended: ConvergenceSession = {
      id: session.id,
      read: (statement) => session.read(statement),
      apply: (statement) => session.apply(statement),
      write: () => session.write(EndSession(session.id)),
    };
    try {
      const observed = await Observe(ended, plan);
      const failure = await ConvergeTable(
        ended,
        { plan, observed },
        "safe",
      ).then(() => "converged", String);
      expect(failure).to.match(
        /failed at backfill 'b': (Query execution was interrupted|Connection was killed)/,
      );
    } finally {
      session.destroy();
    }
  });
});

describe("a convergence step another session ran first", function () {
  this.timeout(60_000);

  after(() => {
    Schemas.unregister("raced_reference");
  });

  it("counts as done, and convergence goes on from there", async () => {
    const schemaId = "raced";
    await Prepare(schemaId);
    Schemas.unregister(schemaId);
    const table = StoredTable(schemaId);
    const plan = ContendedPlan(schemaId);
    const session = await AcquireConnection();
    let isRaced = false;
    const raced: ConvergenceSession = {
      id: session.id,
      read: (statement) => session.read(statement),
      write: (statement) => session.write(statement),
      apply: async (statement) => {
        if (!isRaced) {
          isRaced = true;
          await Run(
            sql`ALTER TABLE ${table} ADD COLUMN b LONGTEXT NULL COMMENT ${lit(PENDING)}`,
          );
        }
        return session.apply(statement);
      },
    };
    try {
      const observed = await Observe(raced, plan);
      await ConvergeTable(raced, { plan, observed }, "safe");
      await ConvergeIndexes(raced, plan, new AbortController().signal);
    } finally {
      session.release();
    }
    expect(isRaced).to.equal(true);
    await Prepare("raced_reference");
    await RegisterHere("raced_reference");
    expect(await Snapshot(PhysicalName(schemaId))).to.deep.equal(
      await Snapshot(PhysicalName("raced_reference")),
    );
  });
});

/** A connection of another process, outside this one's pool, holding the tables lock of each schema. */
async function HoldTablesPhasesElsewhere(
  url: string,
  schemaIds: readonly string[],
): Promise<Connection> {
  const dialect = GetDialect();
  const elsewhere = await createConnection(url);
  for (const schemaId of schemaIds) {
    const name = await LockName(
      { read: Read },
      dialect,
      "tables",
      SchemaKey(schemaId),
    );
    const take = Bind(dialect.session.acquireLock(name));
    const [rows] = await elsewhere.query<RowDataPacket[]>(take.sql, [
      ...take.args,
    ]);
    expect(Number(rows[0]?.acquired), "the lock is free to take").to.equal(1);
  }
  return elsewhere;
}

describe("tables phases waiting for another process's convergence", function () {
  this.timeout(60_000);
  const reader = "tables_phase_reader";
  const waiting = ["tables_phase_waiting_a", "tables_phase_waiting_b"];
  const waited = 300;
  let restore: ResolvedOptions;

  before(async () => {
    await Prepare(reader);
    restore = GetOptions();
    await Reconnect({
      ...restore,
      pool: { ...restore.pool, connectionLimit: waiting.length },
    });
  });

  after(async () => {
    for (const schemaId of [reader, ...waiting]) {
      Schemas.unregister(schemaId);
    }
    await Reconnect(restore);
  });

  it("hold no pooled connection while they wait, so a read of a ready schema runs", async () => {
    const elsewhere = await HoldTablesPhasesElsewhere(restore.url, waiting);
    const registrations = waiting.map((schemaId) =>
      Schemas.register(schemaId, BEFORE),
    );
    await delay(waited);
    const read = Read(
      sql`SELECT a FROM ${StoredTable(reader)} WHERE _instance = '' AND _id = '0000'`,
    );
    const isPrompt = await SettlesWithin(read, waited * 10);
    await elsewhere.end();
    expect(
      isPrompt,
      "the read is not queued behind the waiting tables phases",
    ).to.equal(true);
    expect((await read)[0]?.get("a")).to.equal("a-0");
    await Promise.all(registrations);
    for (const schemaId of waiting) {
      await WaitForIndexes(schemaId);
    }
  });
});
