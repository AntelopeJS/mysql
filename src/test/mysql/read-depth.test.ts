import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";
import type { RowDataPacket } from "mysql2/promise";
import type { Stream } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

import { param, sql } from "../../statement";
import {
  AcquireConnection,
  GetDialect,
  type HeldConnection,
  Read,
} from "../../connection";
import { GetOptions } from "../../config";
import { Compiled } from "../compiled";
import { Native } from "../native";
import { Reconnect, StoredTable } from "../tables";
import { HandedOver, InBatchesOfOne } from "../batches";
import type { Nest, Row } from "../watch";

function Nested(levels: number): Nest {
  let value: Nest = "🦌 deep";
  for (let level = 0; level < levels; level += 1) {
    value = { n: value };
  }
  return value;
}

async function Nests(levels: number): Promise<boolean> {
  const text = `${"[".repeat(levels)}${"]".repeat(levels)}`;
  return Read(sql`SELECT JSON_VALID(${param(text)}) AS valid`).then(
    ([row]) => Number(row.get("valid")) === 1,
    () => false,
  );
}

/** The deepest document a column holds, as deep as the server validates. */
async function DeepestInColumn(): Promise<number> {
  let inColumn = 100;
  while (!(await Nests(inColumn))) {
    inColumn -= 1;
  }
  return inColumn;
}

/** The rows a read answered, `too deep` for the engine's too-deep error, or another error's text. */
type Answered = readonly Row[] | string;

/**
 * What a read of a row holding the deepest document, merged one level up, should answer: the row
 * merged where the server builds one level more, and the engine's too-deep error otherwise.
 */
async function Expected(inColumn: number): Promise<Answered> {
  return (await Nests(inColumn + 1))
    ? [{ _id: "deepest", label: "merged", tree: Nested(inColumn) }]
    : "too deep";
}

async function Answer(read: Promise<Row[]>): Promise<Answered> {
  return read.catch((err: unknown) =>
    err instanceof Error && GetDialect().capture.tooDeep(err)
      ? "too deep"
      : String(err),
  );
}

/**
 * How a cursor ended: `whole`, `short` where it ended without a failure before its last row, `too
 * deep` for the engine's too-deep error, or another error's text.
 */
function Ending(failure: Error | undefined, isWhole: boolean): string {
  if (failure === undefined) {
    return isWhole ? "whole" : "short";
  }
  return GetDialect().capture.tooDeep(failure) ? "too deep" : failure.message;
}

async function Iterated<T>(query: Stream<T>): Promise<T[]> {
  const read: T[] = [];
  for await (const value of query) {
    read.push(value);
  }
  return read;
}

const depth = new Schema<{ rows: Row }>("read-depth", {
  rows: { fields: { label: "string", tree: "object" }, indexes: {} },
});

const cursorDepth = new Schema<{ rows: Row }>("read-depth-cursor", {
  rows: { fields: { label: "string", tree: "object" }, indexes: {} },
});

const batchedDepth = new Schema<{ rows: Row }>("read-depth-batched", {
  rows: { fields: { label: "string", tree: "object" }, indexes: {} },
});

describe("a plain read that builds a document deeper than the server builds", function () {
  this.timeout(30_000);

  it("fails with the engine's too-deep error, or answers the document where the server builds it", async () => {
    const inColumn = await DeepestInColumn();
    const rows = depth.instance().table("rows");
    await rows.insert({ _id: "deepest", tree: Nested(inColumn) }).run();
    const expected = await Expected(inColumn);
    expect(
      await Answer(rows.map((row) => row.merge({ label: "merged" })).run()),
    ).to.deep.equal(expected);
  });
});

const plain = new Schema<{ rows: Row; sorted: Row }>("read-depth-plain", {
  rows: {
    fields: { label: "string", tree: "object" },
    indexes: { label: {} },
  },
  sorted: { fields: { tree: "object" }, indexes: { tree: {} } },
});

/** Deeper than MariaDB 11.8 builds, and stored only by a client that turns the column's check off. */
const PAST_CHECK = 40;

/** How many times a session's statements asked the server for its warnings. */
async function WarningsAsked(held: HeldConnection): Promise<number> {
  const [rows] = await Native(held).query<RowDataPacket[]>(
    "SHOW SESSION STATUS LIKE 'Com_show_warnings'",
  );
  return Number(rows[0]?.Value);
}

describe("a read that calls no JSON function", function () {
  this.timeout(30_000);

  it("does not ask the server for its warnings", async () => {
    const rows = plain.instance().table("rows");
    await rows.insert({ _id: "a", label: "x", tree: Nested(1) }).run();
    const held = await AcquireConnection();
    try {
      const before = await WarningsAsked(held);
      for (const read of [rows.get("a"), rows.getAll(["x"], "label")]) {
        expect(await held.read(Compiled(read))).to.have.length(1);
      }
      expect((await WarningsAsked(held)) - before).to.equal(0);
    } finally {
      held.release();
    }
  });

  it("fails with the engine's too-deep error where it sorts by an index over a document that is too deep", async function () {
    if (!GetDialect().capture.warnings) {
      this.skip();
    }
    const rows = plain.instance().table("sorted");
    const shallow = { _id: "shallow", tree: Nested(1) };
    const deep = { _id: "deep", tree: Nested(PAST_CHECK) };
    await rows.insert(shallow).run();
    const client = await AcquireConnection();
    try {
      await client.apply(sql`SET check_constraint_checks = 0, sql_mode = ''`);
      await client.apply(
        sql`INSERT INTO ${StoredTable("read-depth-plain", "sorted")} (_id, _instance, tree) VALUES (${param(deep._id)}, '', ${param(JSON.stringify(deep.tree))})`,
      );
    } finally {
      client.destroy();
    }
    expect(await Answer(rows.orderBy("tree").run())).to.deep.equal(
      (await Nests(PAST_CHECK)) ? [shallow, deep] : "too deep",
    );
  });
});

const DEEP = sql`SELECT JSON_VALID(${param("[".repeat(100) + "]".repeat(100))}) AS valid`;

/** Calls a JSON function, so the read asks for its warnings, and would find those an earlier read left. */
const TABLELESS = sql`SELECT JSON_VALID('1') AS one`;

/** Long enough for a result of one row to end after the row was read. */
const END_ARRIVES_MS = 300;

function Ones(
  rows: readonly Pick<ReadonlyMap<string, unknown>, "get">[],
): number[] {
  return rows.map((row) => Number(row.get("one")));
}

describe("a table-less read after a too-deep read on the same connection", function () {
  this.timeout(30_000);

  it("answers its rows on a held connection", async () => {
    const held = await AcquireConnection();
    try {
      await held.read(DEEP).catch(() => undefined);
      expect(Ones(await held.read(TABLELESS))).to.deep.equal([1]);
    } finally {
      held.release();
    }
  });

  it("answers its rows on pooled connections", async () => {
    for (let read = 0; read < 20; read += 1) {
      await Read(DEEP).catch(() => undefined);
      expect(Ones(await Read(TABLELESS))).to.deep.equal([1]);
    }
  });
});

describe("a cursor that builds a document deeper than the server builds", function () {
  this.timeout(30_000);

  let inColumn = 0;

  before(async () => {
    inColumn = await DeepestInColumn();
    await cursorDepth
      .instance()
      .table("rows")
      .insert({ _id: "deepest", tree: Nested(inColumn) })
      .run();
  });

  function Merged() {
    return cursorDepth
      .instance()
      .table("rows")
      .map((row) => row.merge({ label: "merged" }));
  }

  it("fails with the engine's too-deep error, or answers the document where the server builds it", async () => {
    const expected = await Expected(inColumn);
    expect(await Answer(Iterated(Merged()))).to.deep.equal(expected);
  });

  it("leaves its connection answering a table-less read", async () => {
    for (let read = 0; read < 20; read += 1) {
      await Iterated(Merged()).catch(() => undefined);
      expect(Ones(await Read(TABLELESS))).to.deep.equal([1]);
    }
  });

  it("leaves its connection answering a table-less read when closed after its last row", async () => {
    const restore = GetOptions();
    await Reconnect({ ...restore, cursorBatchSize: 1 });
    try {
      for (let read = 0; read < 5; read += 1) {
        const cursor = Merged()[Symbol.asyncIterator]();
        await cursor.next().catch(() => undefined);
        await delay(END_ARRIVES_MS);
        await cursor.return?.();
        expect(Ones(await Read(TABLELESS))).to.deep.equal([1]);
      }
    } finally {
      await Reconnect(restore);
    }
  });
});

describe("a cursor of batches of one over rows around a document deeper than the server builds", function () {
  this.timeout(30_000);

  InBatchesOfOne();

  let inColumn = 0;

  before(async () => {
    inColumn = await DeepestInColumn();
    await batchedDepth
      .instance()
      .table("rows")
      .insert([
        { _id: "a", tree: Nested(1) },
        { _id: "deepest", tree: Nested(inColumn) },
        { _id: "z", tree: Nested(1) },
      ])
      .run();
  });

  it("hands over only rows it read whole before it fails with the engine's too-deep error", async () => {
    const merged = [
      { _id: "a", label: "merged", tree: Nested(1) },
      { _id: "deepest", label: "merged", tree: Nested(inColumn) },
      { _id: "z", label: "merged", tree: Nested(1) },
    ];
    const { rows, failure } = await HandedOver(
      batchedDepth
        .instance()
        .table("rows")
        .orderBy("_id")
        .map((row) => row.merge({ label: "merged" })),
    );
    expect(rows).to.deep.equal(merged.slice(0, rows.length));
    expect(Ending(failure, rows.length === merged.length)).to.equal(
      (await Nests(inColumn + 1)) ? "whole" : "too deep",
    );
  });
});
