import assert from "node:assert";
import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { type Sql, int, sql } from "../statement";
import { GetDialect, OnDedicatedConnection, Read } from "../connection";
import type { Failure } from "../dialect/error-types";
import { WaitForIndexes } from "../implementations/database/schema";
import { UntilWaiting } from "./compete";
import { OnPostgres, OnSqlite, OnSqlServer, Padded } from "./native-sql";
import { AsRead, Numbers, PhysicalTable, Run, StoredTable } from "./tables";
import { Pause } from "./watch";

interface Item {
  _id: string;
  n?: number;
  g?: number;
}

/** A row whose `n` no other row may hold, with a revision no field declares. */
interface Coded extends Item {
  rev?: string;
}

const SCHEMA_ID = "write-contention";
const WRITERS = 20;

/** The rows a table holds once seeded, unless a test asks for more. */
const SEEDED = 1000;

/** The rows the nested target selects out of the thousand the table holds. */
const NESTED_ROWS = 200;

/** The lowest `n` the nested deletes select, past every row the nested updates select. */
const DELETED_FROM = 900;

/**
 * Whether a write that waited for a row selects it again as the row now stands. PostgreSQL tests the
 * filters on it again, though not always one that follows a slice, and takes no other row in its
 * place, as docs/engines/postgresql.md says.
 */
const RunsTheReadAgain = () => !OnPostgres();

/**
 * Whether an update of several rows gives up its first wait for one and runs again. Only the wait of
 * a later run keeps the rows the update has locked until the other transaction asks for one.
 */
const GivesUpFirstWait = () => OnPostgres() || OnSqlServer();

/** The rows each writer of a claim queue takes. */
const CLAIMED = 5;

/** More rows than a write split into statements of a thousand keys would change in one. */
const PAST_ONE_STATEMENT = 1500;

/**
 * Longer than PostgreSQL's `deadlock_timeout`. A wait looks for a deadlock once, that long after it
 * starts, so a transaction that has waited this long is never the one PostgreSQL ends.
 */
const PAST_DEADLOCK_CHECK_MS = 1500;

const contended = new Schema<{ items: Item; sorted: Item; coded: Coded }>(
  SCHEMA_ID,
  {
    items: { fields: { n: "number", g: "number" }, indexes: {} },
    sorted: { fields: { n: "number", g: "number" }, indexes: { n: {} } },
    coded: {
      fields: { n: "number", g: "number" },
      indexes: { n: { unique: true } },
    },
  },
);
const items = () => contended.instance().table("items");
const sorted = () => contended.instance().table("sorted");
const coded = () => contended.instance().table("coded");
const table = (name = "items") => StoredTable(SCHEMA_ID, name);

function Failures(outcomes: PromiseSettledResult<unknown>[]): string[] {
  return outcomes.flatMap((outcome) =>
    outcome.status === "rejected" ? [String(outcome.reason)] : [],
  );
}

/** The kind of each server error the module reads while `work` runs, which `work` can watch grow. */
async function FailuresRead(
  work: (kinds: readonly Failure["kind"][]) => Promise<void>,
): Promise<Failure["kind"][]> {
  const { errors } = GetDialect();
  const original = { ...errors };
  const kinds: Failure["kind"][] = [];
  errors.classify = (error) => {
    const failure = original.classify(error);
    kinds.push(failure.kind);
    return failure;
  };
  try {
    await work(kinds);
  } finally {
    Object.assign(errors, original);
  }
  return kinds;
}

/** How many deadlocks SQL Server has ended since it started. */
async function DeadlocksEnded(): Promise<number> {
  const [row] = await Read(
    sql`SELECT cntr_value AS c FROM sys.dm_os_performance_counters WHERE counter_name = 'Number of Deadlocks/sec' AND instance_name = '_Total'`,
  );
  return Number(row?.get("c"));
}

/** What a deadlocked write answers, or how the server failed it. */
type Deadlocked<T> = { answer: T } | { failed: Failure["kind"] };

/**
 * Deadlocks `write`, a statement on `name` that the server ends, then rolls the other transaction
 * back. That one runs `held`, which `write` waits for, then `crossed`, which waits for `write`. It
 * first changes a hundred rows, since MySQL and MariaDB end the transaction that changed fewer.
 * PostgreSQL looks for a deadlock once, `deadlock_timeout` after a wait starts, and ends the
 * transaction whose look finds it: `write` waits first, so its look must come after `crossed` waits,
 * which a slow runner can take more than the default second to reach.
 */
async function Deadlock<T>(
  name: string,
  write: () => Promise<T>,
  held: Sql,
  crossed: Sql,
): Promise<Deadlocked<T>> {
  const ended = OnSqlServer() ? await DeadlocksEnded() : 0;
  if (OnPostgres()) {
    await Run(sql`ALTER SYSTEM SET deadlock_timeout = '5s'`);
    await Run(sql`SELECT pg_reload_conf()`);
  }
  try {
    const outcome = await OnDedicatedConnection(async (other) => {
      if (OnSqlServer()) {
        await other.apply(sql`SET DEADLOCK_PRIORITY HIGH`);
      }
      await other.begin("session");
      await Run(
        sql`UPDATE ${table(name)} SET g = 0 WHERE _instance = '' AND _id >= '0500' AND _id < '0600'`,
        other,
      );
      await Run(held, other);
      const pending = write().then(
        (answer): Deadlocked<T> => ({ answer }),
        (err: unknown): Deadlocked<T> => {
          assert(err instanceof Error);
          return { failed: GetDialect().errors.classify(err).kind };
        },
      );
      await UntilWaiting(`%${PhysicalTable(SCHEMA_ID, name)}%`);
      await Run(crossed, other);
      await other.rollback();
      if (OnSqlServer()) {
        await other.apply(sql`SET DEADLOCK_PRIORITY NORMAL`);
      }
      return pending;
    });
    if (OnSqlServer()) {
      expect(await DeadlocksEnded()).to.be.greaterThan(ended);
    }
    return outcome;
  } finally {
    if (OnPostgres()) {
      await Run(sql`ALTER SYSTEM RESET deadlock_timeout`);
      await Run(sql`SELECT pg_reload_conf()`);
    }
  }
}

/** SQL Server runs a deadlocked write of one statement again, and every other server fails it. */
function RunAgainOnSqlServer<T>(answer: T): Deadlocked<T> {
  return OnSqlServer() ? { answer } : { failed: "deadlock" };
}

/**
 * The thousand rows of the indexed table, sorted by the index ascending for writer `i` and
 * descending for the next, as the block a later `filter` nests.
 */
function SortedBy(i: number) {
  return sorted()
    .orderBy("n", i % 2 === 0 ? "asc" : "desc")
    .slice(0, SEEDED);
}

/** Fills `name` with `rows` rows, `n` from 0 up, and no `g`. */
async function Seeded(name: string, rows = SEEDED): Promise<void> {
  await WaitForIndexes(SCHEMA_ID);
  await Run(sql`DELETE FROM ${table(name)}`);
  await Run(
    sql`INSERT INTO ${table(name)} (_id, _instance, n) SELECT ${Padded(sql`n`, 4)}, '', n FROM ${Numbers(4)} AS numbers WHERE n < ${int(rows)}`,
  );
}

/** A write's answer and the rows per `g` it left, or the errno the server refused it with. */
type WriteOutcome =
  | { readonly answer: number; readonly groups: readonly string[][] }
  | { readonly refused: string };

async function Outcome(write: () => Promise<number>): Promise<WriteOutcome> {
  try {
    const answer = await write();
    const rows = await Read(
      sql`SELECT g, COUNT(*) AS c FROM ${table()} GROUP BY g ORDER BY g`,
    );
    const groups = rows.map((row) => [
      String(row.get("g")),
      String(row.get("c")),
    ]);
    return { answer, groups };
  } catch (err) {
    const errno = err instanceof Error && "errno" in err ? err.errno : err;
    return { refused: String(errno) };
  }
}

describe("writes that contend for rows", function () {
  this.timeout(60_000);

  beforeEach(() => Seeded("items"));

  it("runs an update again when another transaction deadlocks it", async function () {
    if (OnSqlite()) {
      this.skip();
    }
    const failures = await FailuresRead((read) =>
      OnDedicatedConnection((gate) =>
        OnDedicatedConnection(async (other) => {
          await gate.begin("session");
          await Run(
            sql`UPDATE ${table()} SET n = n + 1 WHERE _instance = '' AND _id = '0050'`,
            gate,
          );
          await other.begin("session");
          await Run(
            sql`UPDATE ${table()} SET n = n + 1 WHERE _instance = '' AND _id >= '0500' AND _id < '0600'`,
            other,
          );
          const update = items()
            .getAll(["0000", "0050", "0500"])
            .update({ n: -1 })
            .run()
            .then(
              (count) => count,
              (err: unknown) => String(err),
            );
          await UntilWaiting(
            `%${PhysicalTable(SCHEMA_ID, "items")}%`,
            () => !GivesUpFirstWait() || read.includes("lockWait"),
          );
          await Promise.all([
            Run(
              sql`UPDATE ${table()} SET n = n + 1 WHERE _instance = '' AND _id = '0000'`,
              other,
            ),
            Pause(PAST_DEADLOCK_CHECK_MS).then(() => gate.commit()),
          ]);
          await other.commit();
          expect(await update).to.equal(3);
        }),
      ),
    );
    expect(failures).to.include("deadlock");
  });

  it("lets concurrent updates and deletes of overlapping rows all succeed", async () => {
    const outcomes = await Promise.allSettled([
      ...Array.from({ length: WRITERS }, (_, i) =>
        items()
          .filter((row) => row.key("n").ge(0))
          .update({ n: i + 1 })
          .run(),
      ),
      ...Array.from({ length: WRITERS }, (_, i) =>
        items()
          .filter((row) => row.key("_id").ge(String(i * 50).padStart(4, "0")))
          .delete()
          .run(),
      ),
    ]);
    expect(Failures(outcomes)).to.deep.equal([]);
    expect(await items().count().run()).to.equal(0);
  });

  it("applies every increment that concurrent mapper updates of one row answer", async () => {
    const outcomes = await Promise.allSettled(
      Array.from({ length: WRITERS }, () =>
        items()
          .get("0000")
          .update((row) => ({ n: row.key("n").add(1) }))
          .run(),
      ),
    );
    expect(Failures(outcomes)).to.deep.equal([]);
    const answers = outcomes.map((outcome) =>
      outcome.status === "fulfilled" ? outcome.value : undefined,
    );
    expect(answers).to.deep.equal(Array.from({ length: WRITERS }, () => 1));
    expect(await items().get("0000").run()).to.deep.equal(
      AsRead({ _id: "0000", n: WRITERS, g: null }, ["g"]),
    );
  });
});

describe("a deadlocked write of one statement", function () {
  this.timeout(60_000);

  beforeEach(async function () {
    if (OnSqlite()) {
      this.skip();
    }
    await Seeded("items");
  });

  it("applies a deadlocked atomic mutation once on SQL Server, and fails it elsewhere", async () => {
    await Seeded("coded");
    const outcome = await Deadlock(
      "coded",
      () =>
        coded()
          .atomicMutation("0000", {
            type: "update",
            revisionField: "rev",
            expectedRevision: { kind: "missing" },
            nextRevision: "1",
            patch: { n: 5000 },
          })
          .run(),
      sql`UPDATE ${table("coded")} SET n = 5000 WHERE _instance = '' AND _id = '0001'`,
      sql`UPDATE ${table("coded")} SET g = 1 WHERE _instance = '' AND _id = '0000'`,
    );
    expect(outcome).to.deep.equal(RunAgainOnSqlServer("applied"));
    expect(await coded().get("0000").run()).to.deep.include({
      n: OnSqlServer() ? 5000 : 0,
    });
    expect(await coded().count().run()).to.equal(SEEDED);
  });

  it("stores a deadlocked insert once on SQL Server, and fails it elsewhere", async () => {
    const outcome = await Deadlock(
      "items",
      () =>
        items()
          .insert([{ _id: "x1" }, { _id: "x2" }])
          .run(),
      sql`INSERT INTO ${table()} (_id, _instance) VALUES ('x2', '')`,
      sql`INSERT INTO ${table()} (_id, _instance) VALUES ('x1', '')`,
    );
    expect(outcome).to.deep.equal(RunAgainOnSqlServer(["x1", "x2"]));
    expect(await items().count().run()).to.equal(
      OnSqlServer() ? SEEDED + 2 : SEEDED,
    );
  });
});

describe("an instance destroyed while another transaction holds its rows", function () {
  this.timeout(60_000);

  it("is destroyed whole once that transaction has deadlocked it", async function () {
    if (OnSqlite()) {
      this.skip();
    }
    await Seeded("sorted");
    await contended.createInstance("doomed").run();
    const doomed = contended.instance("doomed");
    await doomed.table("items").insert({ _id: "a" }).run();
    await doomed.table("sorted").insert({ _id: "a" }).run();
    const outcome = await Deadlock(
      "sorted",
      () => contended.destroyInstance("doomed").run(),
      sql`UPDATE ${table("sorted")} SET g = 1 WHERE _instance = 'doomed' AND _id = 'a'`,
      sql`UPDATE ${table("items")} SET g = 1 WHERE _instance = 'doomed' AND _id = 'a'`,
    );
    expect(outcome).to.deep.equal({ answer: undefined });
    expect(await doomed.table("items").count().run()).to.equal(0);
    expect(await doomed.table("sorted").count().run()).to.equal(0);
    expect(await contended.listInstances().run()).to.not.include("doomed");
  });
});

describe("writes through a target nested in the read, from writers ordering it either way", function () {
  this.timeout(60_000);

  for (const [name, target, label] of [
    ["items", items, "the read"],
    ["sorted", sorted, "an indexed sort"],
  ] as const) {
    it(`applies every write through a nested target over ${label}`, async () => {
      await Seeded(name);
      const outcomes = await Promise.allSettled(
        Array.from({ length: WRITERS }, (_, i) =>
          target()
            .orderBy("n", i % 2 === 0 ? "asc" : "desc")
            .slice(0, SEEDED)
            .filter((row) => row.key("n").lt(NESTED_ROWS))
            .update((row) => ({ g: row.key("g").default(0).add(1) }))
            .run(),
        ),
      );
      expect(Failures(outcomes)).to.deep.equal([]);
      const written = await target()
        .filter((row) => row.key("g").eq(WRITERS))
        .count()
        .run();
      expect(written).to.equal(NESTED_ROWS);
    });
  }
});

describe("writes through a nested target over an indexed sort", function () {
  this.timeout(60_000);

  beforeEach(() => Seeded("sorted"));

  it("applies nested updates and deletes of different rows at once", async () => {
    const outcomes = await Promise.allSettled([
      ...Array.from({ length: WRITERS }, (_, i) =>
        SortedBy(i)
          .filter((row) => row.key("n").lt(NESTED_ROWS))
          .update((row) => ({ g: row.key("g").default(0).add(1) }))
          .run(),
      ),
      ...Array.from({ length: WRITERS }, (_, i) =>
        SortedBy(i)
          .filter((row) => row.key("n").ge(DELETED_FROM + i))
          .delete()
          .run(),
      ),
    ]);
    expect(Failures(outcomes)).to.deep.equal([]);
    const written = await sorted()
      .filter((row) => row.key("g").eq(WRITERS))
      .count()
      .run();
    expect(written).to.equal(NESTED_ROWS);
    const left = await sorted()
      .filter((row) => row.key("n").ge(DELETED_FROM))
      .count()
      .run();
    expect(left).to.equal(0);
  });

  it("writes no row that left a nested target while the write waited for it", async function () {
    if (!RunsTheReadAgain()) {
      this.skip();
    }
    const outcomes = await Promise.allSettled(
      Array.from({ length: WRITERS }, (_, i) =>
        SortedBy(i)
          .filter((row) => row.key("n").lt(NESTED_ROWS))
          .filter((row) => row.key("g").default(0).eq(0))
          .update((row) => ({ g: row.key("g").default(0).add(1) }))
          .run(),
      ),
    );
    expect(Failures(outcomes)).to.deep.equal([]);
    const answers = outcomes.map((outcome) =>
      outcome.status === "fulfilled" ? outcome.value : 0,
    );
    expect(answers.reduce((sum, answer) => sum + answer, 0)).to.equal(
      NESTED_ROWS,
    );
    const once = await sorted()
      .filter((row) => row.key("g").eq(1))
      .count()
      .run();
    expect(once).to.equal(NESTED_ROWS);
  });

  it("claims as many rows as a queue taken one writer at a time, through a nested target", async function () {
    if (!RunsTheReadAgain()) {
      this.skip();
    }
    const outcomes = await Promise.allSettled(
      Array.from({ length: WRITERS }, () =>
        sorted()
          .filter((row) => row.key("g").default(0).eq(0))
          .orderBy("n")
          .slice(0, CLAIMED)
          .filter((row) => row.key("n").ge(0))
          .update({ g: 1 })
          .run(),
      ),
    );
    expect(Failures(outcomes)).to.deep.equal([]);
    const answers = outcomes.map((outcome) =>
      outcome.status === "fulfilled" ? outcome.value : 0,
    );
    expect(answers).to.deep.equal(
      Array.from({ length: WRITERS }, () => CLAIMED),
    );
    const claimed = await sorted()
      .filter((row) => row.key("g").eq(1))
      .count()
      .run();
    expect(claimed).to.equal(WRITERS * CLAIMED);
  });

  it("applies every write through a sorted and sliced target, from writers sorting it either way", async () => {
    const outcomes = await Promise.allSettled(
      Array.from({ length: WRITERS }, (_, i) =>
        SortedBy(i)
          .update((row) => ({ g: row.key("g").default(0).add(1) }))
          .run(),
      ),
    );
    expect(Failures(outcomes)).to.deep.equal([]);
    const written = await sorted()
      .filter((row) => row.key("g").eq(WRITERS))
      .count()
      .run();
    expect(written).to.equal(SEEDED);
  });
});

describe("a write through a nested target of many rows", function () {
  this.timeout(60_000);

  beforeEach(() => Seeded("items", PAST_ONE_STATEMENT));

  it("writes what the same write through a flat target writes", async () => {
    const unset = () =>
      items()
        .filter((row) => row.key("g").default(0).eq(0))
        .count();
    const flat = await Outcome(() =>
      items()
        .update(() => ({ g: unset() }))
        .run(),
    );
    await Seeded("items", PAST_ONE_STATEMENT);
    const nested = await Outcome(() =>
      items()
        .orderBy("n")
        .slice(0, 2 * PAST_ONE_STATEMENT)
        .filter((row) => row.key("n").ge(0))
        .update(() => ({ g: unset() }))
        .run(),
    );
    expect(nested).to.deep.equal(flat);
  });
});

/** Enough rows that twenty writers sorting both ways keep meeting while they scan. */
const COMPUTED_ROWS = 9000;

/** The rows the writers through a computed bound select out of those. */
const COMPUTED_PICKED = 500;

/** How many times the twenty writers run, each over freshly seeded rows. */
const COMPUTED_ROUNDS = 5;

describe("writes through a slice whose bound the query computes", function () {
  this.timeout(180_000);

  it("applies every write from twenty writers sorting the table either way", async () => {
    await Seeded("items", COMPUTED_ROWS);
    for (let round = 0; round < COMPUTED_ROUNDS; round += 1) {
      await Seeded("sorted", COMPUTED_ROWS);
      const outcomes = await Promise.allSettled(
        Array.from({ length: WRITERS }, (_, i) =>
          sorted()
            .orderBy("n", i % 2 === 0 ? "asc" : "desc")
            .slice(0, items().count())
            .filter((row) => row.key("n").lt(COMPUTED_PICKED))
            .update((row) => ({ g: row.key("g").default(0).add(1) }))
            .run(),
        ),
      );
      expect(Failures(outcomes)).to.deep.equal([]);
      const written = await sorted()
        .filter((row) => row.key("g").eq(WRITERS))
        .count()
        .run();
      expect(written).to.equal(COMPUTED_PICKED);
    }
  });
});
