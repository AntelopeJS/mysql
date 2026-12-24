import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions, type Options } from "../config";
import { type Sql, param, sql } from "../statement";
import {
  AcquireConnection,
  GetDialect,
  type HeldConnection,
  OnDedicatedConnection,
} from "../connection";
import { ReapOnce } from "../implementations/database/reaper";
import { OnSqlServer, OnSqlite } from "./native-sql";
import {
  LogTable,
  LoggedBy,
  LogsWholeRows,
  Reconnect,
  Run,
  StoredTable,
} from "./tables";
import {
  Delivered,
  type Feed,
  Opened,
  Pause,
  QUIET_MS,
  type Row,
  SettlesWithin,
} from "./watch";

const POLL_INTERVAL_MS = 100;

/**
 * A retention every row logged before the pause exceeds. Where the log keeps one high-water for
 * every table, a feed follows it at each poll, so the retention spans a few of them.
 */
function RetentionMs(): number {
  return LogsWholeRows() ? 3 * POLL_INTERVAL_MS : 1;
}

/** Whether a feed delivers nothing past an open transaction: one writes at a time, or none is told apart. */
function WaitsForTransactions(): boolean {
  return OnSqlite() || OnSqlServer();
}

const PAUSE_MS = 20;
const REAP_DEADLINE_MS = 10_000;

const sequenced = new Schema<{ rows: Row }>("feeds-sequencer", {
  rows: { fields: { label: "string", meta: "object" }, indexes: {} },
});

describe("the order a change feed delivers in", function () {
  this.timeout(30_000);

  let first: HeldConnection;
  let second: HeldConnection;
  let feed: Feed;
  let table: Sql;

  before(async () => {
    first = await AcquireConnection();
    second = await AcquireConnection();
    table = StoredTable("feeds-sequencer", "rows");
    feed = await Opened(sequenced.instance().table("rows"), "probe");
  });

  after(async () => {
    await feed.return?.();
    first.release();
    second.release();
  });

  function Insert(id: string, label: string) {
    return sql`INSERT INTO ${table} (_id, _instance, label) VALUES (${param(id)}, '', ${param(label)})`;
  }

  function Relabel(id: string, label: string) {
    return sql`UPDATE ${table} SET label = ${param(label)} WHERE _instance = '' AND _id = ${param(id)}`;
  }

  it("delivers a later write after an open transaction's own, where a feed waits for the transaction", async function () {
    if (!WaitsForTransactions()) {
      this.skip();
    }
    await first.begin("session");
    await Run(Insert("held", "a"), first);
    const waiting = Run(Insert("later", "b"), second);
    const next = feed.next();
    expect(await SettlesWithin(next, QUIET_MS)).to.equal(false);
    await first.commit();
    await waiting;
    expect(await Delivered(next)).to.have.nested.property(
      "newValue._id",
      "held",
    );
    expect(await Delivered(feed.next())).to.have.nested.property(
      "newValue._id",
      "later",
    );
  });

  it("delivers a later commit first while an earlier transaction holds its row, then the held row once it commits", async function () {
    if (WaitsForTransactions()) {
      this.skip();
    }
    await first.begin("session");
    await Run(Insert("held", "a"), first);
    await Run(Insert("later", "b"), second);
    expect(await Delivered(feed.next())).to.have.nested.property(
      "newValue._id",
      "later",
    );
    const held = feed.next();
    expect(
      await SettlesWithin(held, QUIET_MS),
      "nothing is delivered while the held transaction is open",
    ).to.equal(false);
    await first.commit();
    expect(await Delivered(held)).to.deep.include({
      changeType: "added",
      newValue: { _id: "held", label: "a" },
    });
  });

  it("keeps two writes of one row in the order they committed", async () => {
    await first.begin("session");
    await Run(Relabel("held", "v1"), first);
    const waiting = Run(Relabel("held", "v2"), second);
    await Pause(QUIET_MS);
    await first.commit();
    await waiting;
    const one = await Delivered(feed.next());
    const two = await Delivered(feed.next());
    expect(one).to.have.property("changeType", "modified");
    expect(one).to.have.nested.property("oldValue.label", "a");
    expect(one).to.have.nested.property("newValue.label", "v1");
    expect(two).to.have.nested.property("oldValue.label", "v1");
    expect(two).to.have.nested.property("newValue.label", "v2");
  });

  it("delivers a JSON column going from SQL NULL to JSON null as the key appearing with null, or absent where the engine reads the two alike", async () => {
    await Run(
      sql`UPDATE ${table} SET meta = ${GetDialect().sql.json.null} WHERE _instance = '' AND _id = 'later'`,
    );
    const change = await Delivered(feed.next());
    expect(change).to.have.property("changeType", "modified");
    expect(change)
      .to.have.property("oldValue")
      .that.does.not.have.property("meta");
    if (LogsWholeRows()) {
      expect(change)
        .to.have.property("newValue")
        .that.does.not.have.property("meta");
      return;
    }
    expect(change).to.have.nested.property("newValue.meta", null);
  });

  it("shows no change for a write that only reorders an object's keys", async () => {
    const json = GetDialect().sql.json;
    const Meta = (text: string) =>
      sql`UPDATE ${table} SET meta = ${json.parse(param(text))} WHERE _instance = '' AND _id = 'later'`;
    await Run(Meta('{"a": 1, "b": [2]}'));
    expect(await Delivered(feed.next())).to.have.nested.property(
      "newValue.meta.a",
      1,
    );
    await Run(Meta('{"b": [2], "a": 1}'));
    if (LogsWholeRows() || OnSqlite() || OnSqlServer()) {
      const reordered = await Delivered(feed.next());
      expect(reordered.newValue).to.deep.equal(reordered.oldValue);
    }
    await Run(Relabel("later", "after-reorder"));
    expect(await Delivered(feed.next())).to.have.nested.property(
      "newValue.label",
      "after-reorder",
    );
  });
});

const numbered = new Schema<{ rows: Row }>("feeds-numbers", {
  rows: { fields: { label: "string", meta: "object" }, indexes: {} },
});

/** A double whose shortest spelling MySQL 8.4 reads back from JSON text as a neighbouring double. */
const LONG_DOUBLE = 123456789.12345679;

describe("a change feed's images of a JSON column", function () {
  this.timeout(30_000);

  it("deliver the doubles it holds exactly", async () => {
    const rows = numbered.instance().table("rows");
    const meta = { long: LONG_DOUBLE, sum: 0.1 + 0.2 };
    await rows.insert({ _id: "exact", meta }).run();
    expect(await rows.get("exact").run()).to.have.deep.property("meta", meta);
    const feed = await Opened(rows, "probe");
    try {
      await rows.get("exact").update({ label: "changed" }).run();
      const modified = await Delivered(feed.next());
      expect({
        before: modified.oldValue?.meta,
        after: modified.newValue?.meta,
      }).to.deep.equal({ before: meta, after: meta });
    } finally {
      await feed.return?.();
    }
  });
});

const churned = new Schema<{ quiet: Row; busy: Row }>("feeds-quiet", {
  quiet: { fields: { label: "string" }, indexes: {} },
  busy: { fields: { label: "string" }, indexes: {} },
});

const Quiet = () => churned.instance().table("quiet");
const Busy = () => churned.instance().table("busy");

/**
 * Logs `count` rows on the busy table, then reaps until none of the busy table's rows is left in
 * the log. One pass may reap nothing: the module's own reaper can hold the pass, and a sequencer
 * pass already running can number the rows after the pause, too late to be past retention.
 */
async function ChurnPastRetention(count: number): Promise<void> {
  const rows = Array.from({ length: count }, (_, index) => ({
    _id: `busy-${Date.now()}-${index}`,
  }));
  await Busy().insert(rows).run();
  const dialect = GetDialect();
  const logged = LoggedBy("feeds-quiet", "busy");
  const deadline = Date.now() + REAP_DEADLINE_MS;
  for (;;) {
    await Pause(PAUSE_MS);
    const left = await OnDedicatedConnection(async (session) => {
      await ReapOnce(session, dialect, RetentionMs());
      const [row] = await session.read(
        sql`SELECT COUNT(*) AS n FROM ${LogTable()} WHERE ${logged}`,
      );
      return Number(row?.get("n"));
    });
    if (left === 0) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `${String(left)} rows of the busy table are still logged after ${String(REAP_DEADLINE_MS)} ms of reaping`,
      );
    }
  }
}

describe("a change feed and the reaper", function () {
  this.timeout(30_000);

  let quiet: Feed;
  let busy: Feed;
  let restore: Options;

  before(async () => {
    restore = GetOptions();
    await Reconnect({ ...restore, changePollIntervalMs: POLL_INTERVAL_MS });
    busy = await Opened(Busy(), "busy-probe");
    quiet = await Opened(Quiet(), "quiet-probe");
  });

  after(async () => {
    await quiet.return?.();
    await busy.return?.();
    await Reconnect(restore);
  });

  it("never ends a feed on a table nobody writes as lapsed while another table churns past retention", async () => {
    const waiting = quiet.next();
    await ChurnPastRetention(50);
    await Quiet().insert({ _id: "quiet-after" }).run();
    expect(await Delivered(waiting)).to.have.nested.property(
      "newValue._id",
      "quiet-after",
    );
  });

  it("ends a feed as lapsed when rows of its own table were reaped before it read them", async () => {
    const failure = await busy.next().then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(failure).to.be.instanceOf(Error);
    expect(String(failure)).to.contain("fell behind the retention window");
  });
});
