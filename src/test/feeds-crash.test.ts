import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../statement";
import { GetDialect, OnDedicatedConnection, Read } from "../connection";
import { ReapOnce } from "../implementations/database/reaper";
import { Run } from "./tables";
import { DeliveredRow, Opened, Pause, type Row } from "./watch";

const RECOVERY_DEADLINE_MS = 30_000;
const RETRY_MS = 100;

/** Enough events that the crash's restarted numbering stays below them for the whole test. */
const LOGGED = 200;

const crashed = new Schema<{ rows: Row }>("feeds-crash", {
  rows: { fields: { label: "string" }, indexes: {} },
});

/** Runs `read` until the server answers it, for a server that is recovering. */
async function OnceUp<T>(read: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + RECOVERY_DEADLINE_MS;
  for (;;) {
    try {
      return await read();
    } catch (err) {
      if (Date.now() > deadline) {
        throw err;
      }
      await Pause(RETRY_MS);
    }
  }
}

async function StartedAt(): Promise<string> {
  const [row] = await Read(
    sql`SELECT pg_postmaster_start_time()::text AS started_at`,
  );
  return String(row.get("started_at"));
}

/**
 * Kills a backend as the kernel's out-of-memory killer does: the shell of `TO PROGRAM` is a child of
 * the backend that runs the statement. PostgreSQL then ends every session and recovers.
 */
async function CrashOneBackend(): Promise<void> {
  const failure = await Run(
    sql`COPY (SELECT 1) TO PROGRAM 'kill -9 $PPID'`,
  ).then(
    () => "the backend answered",
    (err: unknown) => String(err),
  );
  expect(failure).to.match(/terminated|crash|ECONNRESET/i);
}

describe("change feeds across the crash of a PostgreSQL backend", function () {
  this.timeout(60_000);

  before(function () {
    if (GetDialect().id !== "postgres") {
      this.skip();
    }
  });

  it("end where they were open, and deliver where they open after it", async () => {
    const rows = crashed.instance().table("rows");
    const open = await Opened(rows, "open");
    await rows
      .insert(
        Array.from({ length: LOGGED }, (_, index) => ({
          _id: `before-${index}`,
        })),
      )
      .run();
    await OnDedicatedConnection((session) =>
      ReapOnce(session, GetDialect(), 0),
    );
    await open.return?.();

    const during = await Opened(rows, "during");
    const startedAt = await StartedAt();
    await CrashOneBackend();
    expect(await OnceUp(StartedAt)).to.equal(startedAt);

    const answer = await during.next().then(
      (step) => `delivered ${JSON.stringify(step.value)}`,
      (err: unknown) => String(err),
    );
    expect(answer).to.contain("the change log was emptied");

    const after = await Opened(rows, "after");
    try {
      await rows.insert({ _id: "delivered", label: "after the crash" }).run();
      expect(await DeliveredRow(after, "delivered")).to.have.nested.property(
        "newValue.label",
        "after the crash",
      );
    } finally {
      await after.return?.();
    }
  });
});
