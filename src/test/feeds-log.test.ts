import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../statement";
import { AcquireConnection, GetDialect, Read } from "../connection";
import { Native } from "./native";
import { Schemas } from "../implementations/database/schema";
import { OnSqlite, PerFamily } from "./native-sql";
import { LogTable, LogsWholeRows, Run } from "./tables";
import { DeliveredRow, Opened, Pause, QUIET_MS, type Row } from "./watch";

const SCHEMA_ID = "feeds-log";
const DEFINITION = { rows: { fields: { label: "string" }, indexes: {} } };

/**
 * Long enough for the server's clock to reach the next second, the precision MySQL records a
 * table's creation at.
 */
const NEXT_SECOND_MS = 1100;

const logged = new Schema<{ rows: Row }>(SCHEMA_ID, DEFINITION);

/** The statement that creates the log as it stands, comment and all, as `mysqldump` writes it. */
async function LogDefinition(): Promise<string> {
  const [shown] = await Read(sql`SHOW CREATE TABLE ${LogTable()}`);
  return String(shown?.get("Create Table"));
}

/** Deletes every row of the log at once. SQLite has no `TRUNCATE`. */
function EmptyLog(): Promise<void> {
  return Run(
    OnSqlite()
      ? sql`DELETE FROM ${LogTable()}`
      : sql`TRUNCATE TABLE ${LogTable()}`,
  );
}

/** Whether the engine's catalog dates a table, so a log altered or copied by hand reads as another one. */
const DatesTables = () =>
  PerFamily({ mysql: true, postgres: false, sqlite: false });

async function RunText(statement: string): Promise<void> {
  const connection = await AcquireConnection();
  try {
    await Native(connection).query(statement);
  } finally {
    connection.release();
  }
}

/** Creates the dropped log again, as the next process to connect does where a registration does not. */
async function CreateLogAgain(): Promise<void> {
  if (!GetDialect().ddl.transactional) {
    await Schemas.register(SCHEMA_ID, DEFINITION);
    return;
  }
  for (const statement of GetDialect().capture.bootstrap(SCHEMA_ID)) {
    await Run(statement);
  }
}

/** What the loss of a feed whose log is another one says. */
function LostLog(): string {
  return LogsWholeRows()
    ? "the change log was emptied"
    : "the change log was recreated";
}

describe("a change log dropped and created again", function () {
  this.timeout(30_000);

  it("ends an open feed with the loss instead of skipping what it had not read", async () => {
    const rows = logged.instance().table("rows");
    const feed = await Opened(rows, "probe");
    try {
      await rows.insert({ _id: "unread", label: "lost with the log" }).run();
      await Pause(QUIET_MS);
      await Run(sql`DROP TABLE ${LogTable()}`);
      await CreateLogAgain();
      await rows.insert({ _id: "after", label: "logged anew" }).run();
      const failure = await feed.next().then(
        (step) => `delivered ${JSON.stringify(step.value)}`,
        (err: unknown) => String(err),
      );
      expect(failure).to.contain(LostLog());
    } finally {
      await feed.return?.();
    }
  });

  it("ends an open feed with the loss when the log is created again from its own definition", async function () {
    if (!DatesTables()) {
      this.skip();
    }
    const rows = logged.instance().table("rows");
    const feed = await Opened(rows, "copied");
    try {
      const definition = await LogDefinition();
      await rows
        .insert({ _id: "unread-copied", label: "lost with the log" })
        .run();
      await Pause(NEXT_SECOND_MS);
      await Run(sql`DROP TABLE ${LogTable()}`);
      await RunText(definition);
      await Schemas.register(SCHEMA_ID, DEFINITION);
      await rows.insert({ _id: "after-copied", label: "logged anew" }).run();
      const failure = await feed.next().then(
        (step) => `delivered ${JSON.stringify(step.value)}`,
        (err: unknown) => String(err),
      );
      expect(failure).to.contain("the change log was recreated");
    } finally {
      await feed.return?.();
    }
  });
});

/** What an open feed answers next, once `change` ran on the log with no registration after it. */
async function AnsweredAfter(
  probe: string,
  change: () => Promise<void>,
): Promise<string> {
  const rows = logged.instance().table("rows");
  const feed = await Opened(rows, probe);
  try {
    await rows
      .insert({ _id: `${probe}-unread`, label: "written before" })
      .run();
    await Pause(NEXT_SECOND_MS);
    await change();
    await rows.insert({ _id: `${probe}-after`, label: "logged anew" }).run();
    return await feed.next().then(
      (step) => `delivered ${JSON.stringify(step.value)}`,
      (err: unknown) => String(err),
    );
  } finally {
    await feed.return?.();
  }
}

describe("a change log emptied or altered under an open feed", function () {
  this.timeout(30_000);

  it("ends the feed with the loss when the log is truncated", async () => {
    const answer = await AnsweredAfter("truncated", EmptyLog);
    expect(answer).to.contain(LostLog());
  });

  it("ends the feed with the loss when the log is altered", async function () {
    if (!DatesTables()) {
      this.skip();
    }
    const answer = await AnsweredAfter("altered", () =>
      Run(sql`ALTER TABLE ${LogTable()} COMMENT = 'altered by hand'`),
    );
    expect(answer).to.contain(
      "the change log was recreated, altered or emptied",
    );
  });

  it("keeps a feed opened after the log was altered and emptied open through a registration", async () => {
    await Pause(NEXT_SECOND_MS);
    if (DatesTables()) {
      await Run(sql`ALTER TABLE ${LogTable()} COMMENT = 'altered again'`);
    }
    await EmptyLog();
    const rows = logged.instance().table("rows");
    const feed = await Opened(rows, "reopened");
    try {
      await Schemas.register(SCHEMA_ID, DEFINITION);
      await rows.insert({ _id: "reopened-after", label: "logged anew" }).run();
      expect(
        await DeliveredRow(feed, "reopened-after"),
      ).to.have.nested.property("newValue.label", "logged anew");
    } finally {
      await feed.return?.();
    }
  });
});
