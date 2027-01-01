import assert from "node:assert";
import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { type Sql, ident, int, lit, param, sql } from "../statement";
import {
  AcquireConnection,
  GetDialect,
  Read,
  type HeldConnection,
} from "../connection";
import type { NumberingSyntax } from "../dialect/capture";
import { SequenceOnce } from "../implementations/database/sequencer";
import { LogTable, Numbers, PhysicalTable, Run, StoredTable } from "./tables";
import {
  Delivered,
  DeliveredRow,
  type Feed,
  Opened,
  Pause,
  type Row,
} from "./watch";

const SCHEMA_ID = "feeds-row-order";

const ordered = new Schema<{ rows: Row }>(SCHEMA_ID, {
  rows: { fields: { label: "string" }, indexes: {} },
});

/**
 * Ten to this power is how many log rows an open transaction holds, which a pass has to read past
 * before it reaches the rows logged after them: about 150 ms of reading on MySQL and 90 ms on
 * MariaDB, against the millisecond the server takes to commit both writes once the pass scans.
 */
const BacklogPlaces = () => (GetDialect().id === "mariadb" ? 6 : 5);

/**
 * How often the test reads the server's state: longer than InnoDB keeps the snapshot it answers
 * `INNODB_TRX` from, which it takes again only once the table has gone unread for 100 ms.
 */
const POLL_MS = 150;

/** Longer than a statement takes to reach the state a test waits for, once its connection is free. */
const STATE_DEADLINE_MS = 30_000;

/** The procedure that commits its caller's transaction once a given connection scans the log. */
const COMMIT_ON_SCAN = ident("feeds_row_order_commit_on_scan");

/** Seen only when the procedure looks while the pass reads the backlog. */
const PASS_SCANS = "the sequencer pass scans the change log";

/** Holds only when the second write commits before the pass has read the backlog. */
const PASS_STILL_SCANS =
  "the pass still reads the log once the second write has committed";

/**
 * How many times the test races a pass against the two writes. A stalled server thread can close
 * the backlog's window before the server has done its part, and that attempt proves nothing.
 */
const ATTEMPTS = 3;

/** Longer than one attempt takes, a backlog rolled back included. */
const ATTEMPT_MS = 120_000;

/**
 * Whether the connection `id` is scanning the change log in a `SELECT`: MySQL names a running scan
 * `executing` and MariaDB `Sending data`, while the statement before them is still being prepared.
 */
function Scanning(id: Sql): Sql {
  return sql`EXISTS (SELECT 1 FROM information_schema.PROCESSLIST WHERE ID = ${id} AND STATE IN ('executing', 'Sending data') AND INFO LIKE 'SELECT%' AND LOCATE(${lit(GetDialect().capture.log.table)}, INFO) > 0)`;
}

/** Waits until `state` answers a row, and fails naming `premise` when it never does. */
async function Until(state: Sql, premise: string): Promise<void> {
  const deadline = Date.now() + STATE_DEADLINE_MS;
  for (;;) {
    if ((await Read(state)).length > 0) {
      return;
    }
    if (Date.now() > deadline) {
      expect.fail(premise);
    }
    await Pause(POLL_MS);
  }
}

/** Raises `premise` as the error of the statement that broke it. */
function Refuted(premise: string): Sql {
  return sql`SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = ${lit(premise)}`;
}

/**
 * Creates the procedure that commits the caller's transaction once the connection `pass` scans the
 * log, waits until the document in `table` reads as its second write, and refuses unless `pass`
 * still scans then. The server runs every step, so no round trip to a loaded client sits between
 * them.
 */
function CreateCommitOnScan(table: string): Sql {
  return sql`CREATE PROCEDURE ${COMMIT_ON_SCAN} (IN pass BIGINT UNSIGNED) BEGIN
  DECLARE deadline DATETIME(6) DEFAULT SYSDATE(6) + INTERVAL ${int(STATE_DEADLINE_MS)} * 1000 MICROSECOND;
  WHILE NOT ${Scanning(ident("pass"))} DO
    IF SYSDATE(6) > deadline THEN ${Refuted(PASS_SCANS)}; END IF;
  END WHILE;
  COMMIT;
  WHILE NOT EXISTS (SELECT 1 FROM ${ident(table)} WHERE _instance = '' AND _id = 'twice' AND label = 'second') DO
    IF SYSDATE(6) > deadline THEN ${Refuted("the second write commits once the first has")}; END IF;
  END WHILE;
  IF NOT ${Scanning(ident("pass"))} THEN ${Refuted(PASS_STILL_SCANS)}; END IF;
END`;
}

describe("a sequencer pass reading the log while one document is written twice", function () {
  this.timeout(ATTEMPTS * ATTEMPT_MS);

  let writer: HeldConnection;
  let backlog: HeldConnection;
  let rewriter: HeldConnection;
  let sequencer: HeldConnection;
  let feed: Feed;
  const cleanups: (() => void | Promise<void>)[] = [];
  let numbering: NumberingSyntax | undefined;

  function Relabel(label: string) {
    return sql`UPDATE ${StoredTable(SCHEMA_ID, "rows")} SET label = ${param(label)} WHERE _instance = '' AND _id = 'twice'`;
  }

  before(async function () {
    ({ numbering } = GetDialect().capture);
    if (!numbering) {
      this.skip();
    }
    const held = async () => {
      const connection = await AcquireConnection();
      cleanups.push(() => connection.release());
      return connection;
    };
    writer = await held();
    backlog = await held();
    rewriter = await held();
    sequencer = await held();
    cleanups.push(async () => {
      await Run(sql`DROP PROCEDURE IF EXISTS ${COMMIT_ON_SCAN}`);
    });
    await Run(sql`DROP PROCEDURE IF EXISTS ${COMMIT_ON_SCAN}`);
    await Run(CreateCommitOnScan(PhysicalTable(SCHEMA_ID, "rows")));
    const rows = ordered.instance().table("rows");
    feed = await Opened(rows, "probe");
    cleanups.push(async () => {
      await feed.return?.();
    });
    await rows.insert({ _id: "twice", label: "initial" }).run();
    await Delivered(feed.next());
  });

  after(async () => {
    for (const cleanup of cleanups.reverse()) {
      await cleanup();
    }
  });

  async function WrittenTwiceWhilePassReads(
    numbering: NumberingSyntax,
  ): Promise<string | undefined> {
    let broken: string | undefined;
    await Run(sql`START TRANSACTION`, writer);
    await Run(Relabel("first"), writer);
    await Run(sql`START TRANSACTION`, backlog);
    await Run(
      sql`INSERT INTO ${LogTable()} (tbl, inst, op) SELECT 'backlog', '', 'added' FROM ${Numbers(BacklogPlaces())} AS numbers`,
      backlog,
    );
    const second = Run(Relabel("second"), rewriter);
    let pass: Promise<unknown> = Promise.resolve();
    try {
      await Until(
        sql`SELECT 1 FROM information_schema.INNODB_TRX WHERE trx_mysql_thread_id = ${param(rewriter.id)} AND trx_state = 'LOCK WAIT'`,
        "the second write waits on the document's lock",
      );
      const committing = Run(
        sql`CALL ${COMMIT_ON_SCAN} (${param(sequencer.id)})`,
        writer,
      );
      await Until(
        sql`SELECT 1 FROM information_schema.PROCESSLIST WHERE ID = ${param(writer.id)} AND INFO LIKE 'CALL%'`,
        "the procedure watches for the pass before the pass starts",
      );
      pass = SequenceOnce(sequencer, numbering, "wait");
      await committing.catch((err: unknown) => {
        if (
          !(err instanceof Error) ||
          ![PASS_SCANS, PASS_STILL_SCANS].includes(err.message)
        ) {
          throw err;
        }
        broken = err.message;
      });
    } finally {
      await Run(sql`ROLLBACK`, writer);
      await Promise.all([second, pass]);
      await Run(sql`ROLLBACK`, backlog);
    }
    return broken;
  }

  it("numbers the first write before the second, though both commit while the pass reads", async () => {
    assert(numbering, "only a numbered log has a sequencer");
    for (let attempt = 1; ; attempt += 1) {
      const broken = await WrittenTwiceWhilePassReads(numbering);
      if (broken === undefined) {
        break;
      }
      if (attempt === ATTEMPTS) {
        expect.fail(`${broken}, in none of ${ATTEMPTS} attempts`);
      }
      await Run(Relabel("initial"));
      const reset = `reset-${attempt}`;
      await ordered.instance().table("rows").insert({ _id: reset }).run();
      await DeliveredRow(feed, reset);
    }
    const one = await Delivered(feed.next());
    const two = await Delivered(feed.next());
    expect(
      [one.newValue?.label, two.newValue?.label],
      "the feed delivers the document's writes in the order they committed",
    ).to.deep.equal(["first", "second"]);
  });
});
