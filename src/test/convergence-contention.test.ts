import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";

import { Logger } from "../logger";
import { AcquireConnection } from "../connection";
import { type Sql, sql } from "../statement";
import { Schemas } from "../implementations/database/schema";
import { Prepare, RegisterHere } from "./contention";
import { type Exit, RegisterElsewhere } from "./elsewhere";
import { NativeSql, OnSqlServer } from "./native-sql";
import { IsInMemory } from "./sqlite/file";
import { PhysicalName, Snapshot, StoredTable } from "./tables";
import { ShortenLockWaits } from "./lock-waits";

const OTHER_PROCESSES = 2;
/** Longer than a DDL statement waits for a lock under {@link ShortenLockWaits}. */
const HELD_MS = 1500;
const IN_THIS_PROCESS = 2;

/** Has a read keep its lock on the table until its transaction ends, as one does unasked elsewhere. */
function HoldingLocks(): Sql {
  return OnSqlServer() ? sql` WITH (HOLDLOCK)` : sql``;
}

/** Runs `work` with the module's information lines recorded, and answers them. */
async function CaptureInfo(work: () => Promise<void>): Promise<string[]> {
  const logged: string[] = [];
  const original = Logger.Info.bind(Logger);
  Logger.Info = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  try {
    await work();
  } finally {
    Logger.Info = original;
  }
  return logged;
}

describe("one schema registered by several module instances at once", function () {
  this.timeout(120_000);

  after(() => {
    Schemas.unregister("contention_alone");
    Schemas.unregister("contention_together");
  });

  it("converges to what one registration alone builds, every registration succeeding", async function () {
    if (IsInMemory()) {
      this.skip();
    }
    await Prepare("contention_alone");
    await RegisterHere("contention_alone");
    const alone = await Snapshot(PhysicalName("contention_alone"));
    expect(alone.indexes, "the reference built its indexes").to.not.deep.equal(
      [],
    );

    const schemaId = "contention_together";
    await Prepare(schemaId);
    let exits: Exit[] = [];
    const here = await CaptureInfo(async () => {
      const elsewhere = Array.from({ length: OTHER_PROCESSES }, () =>
        RegisterElsewhere(schemaId),
      );
      await Promise.all(
        Array.from({ length: IN_THIS_PROCESS }, () => RegisterHere(schemaId)),
      );
      exits = await Promise.all(elsewhere);
    });
    expect(exits.map(({ code, stderr }) => ({ code, stderr }))).to.deep.equal(
      Array.from({ length: OTHER_PROCESSES }, () => ({ code: 0, stderr: "" })),
    );
    expect(await Snapshot(PhysicalName(schemaId))).to.deep.equal(alone);
    const converged = [...here, ...exits.flatMap((exit) => exit.logged)].filter(
      (line) => line.startsWith(`converged the tables of schema '${schemaId}'`),
    );
    expect(
      converged,
      "one contender converged; the others found nothing to do",
    ).to.have.length(1);
  });
});

describe("a convergence step that meets another session", function () {
  this.timeout(60_000);

  after(() => {
    Schemas.unregister("contention_reference");
    Schemas.unregister("contention_waited");
  });

  ShortenLockWaits();

  it("is tried again once a transaction holding its table ends", async () => {
    const schemaId = "contention_waited";
    await Prepare(schemaId);
    const holder = await AcquireConnection();
    await holder.begin("session");
    await holder.read(
      sql`SELECT _id FROM ${StoredTable(schemaId)}${HoldingLocks()} ORDER BY _id ${NativeSql().first(1)}`,
    );
    const started = Date.now();
    const released = delay(HELD_MS).then(async () => {
      await holder.commit();
      holder.release();
    });
    await RegisterHere(schemaId);
    await released;
    expect(Date.now() - started, "it outwaited one lock timeout").to.be.above(
      HELD_MS,
    );
    await Prepare("contention_reference");
    await RegisterHere("contention_reference");
    expect(await Snapshot(PhysicalName(schemaId))).to.deep.equal(
      await Snapshot(PhysicalName("contention_reference")),
    );
  });
});
