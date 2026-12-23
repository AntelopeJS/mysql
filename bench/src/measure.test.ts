import { writeFileSync } from "node:fs";
import { expect } from "chai";
import { setTimeout as sleep } from "node:timers/promises";
import { CROSS_INSTANCE, Schema } from "@antelopejs/interface-database";

import {
  Book,
  INSTANCE_ID,
  Note,
  Review,
  SCHEMA,
  SCHEMA_ID,
  Shelf,
  SMALL_INSTANCE_ID,
  SMALL_ROWS,
  TABLES,
  type StoredBook,
  type StoredNote,
  type StoredReview,
  type StoredShelf,
} from "./dataset";
import { QueryCases } from "./queries";
import type { OpenQuery, QueryCase, QueryTables } from "./query";
import type {
  CaseCapture,
  CaseTimings,
  RunOutput,
  SeedOutput,
} from "./results";
import { ReadRunSettings, type RunSettings } from "./settings";
import { LogStatements } from "./sqlite-log";

const BATCH = 1000;
const WARMUPS = 2;
const MIN_RUNS = 5;
const CAPTURE_GAP_MS = 250;
const THROWN = "the query threw something other than an Error";

const schema = new Schema<{
  [TABLES.bare]: StoredBook;
  [TABLES.indexed]: StoredBook;
  [TABLES.reviews]: StoredReview;
  [TABLES.shelves]: StoredShelf;
  [TABLES.notes]: StoredNote;
}>(SCHEMA_ID, SCHEMA);

function Tables(indexed: boolean, rows: number): QueryTables {
  const instance = schema.instance(INSTANCE_ID);
  const books = indexed ? TABLES.indexed : TABLES.bare;
  return {
    books: instance.table(books),
    everyBook: schema.instance(CROSS_INSTANCE).table(books),
    reviews: instance.table(TABLES.reviews),
    shelves: instance.table(TABLES.shelves),
    notes: instance.table(TABLES.notes),
    smallNotes: schema.instance(SMALL_INSTANCE_ID).table(TABLES.notes),
    indexed,
    rows,
  };
}

function Now(): number {
  return performance.timeOrigin + performance.now();
}

async function Fill<T>(
  insert: (rows: T[]) => Promise<string[]>,
  rows: number,
  make: (index: number, rows: number) => T,
): Promise<number> {
  const started = performance.now();
  for (let first = 0; first < rows; first += BATCH) {
    const count = Math.min(BATCH, rows - first);
    await insert(
      Array.from({ length: count }, (_, offset) => make(first + offset, rows)),
    );
  }
  return performance.now() - started;
}

/** Opens each feed once, so the statistics taken after the seed know a log as full as the runs find it. */
async function FillLog(settings: RunSettings): Promise<void> {
  for (const query of QueryCases().filter(({ kind }) => kind === "feed")) {
    const feed = await query.open(Tables(query.indexed, settings.rows));
    await feed.close();
  }
}

async function Seed(settings: RunSettings): Promise<SeedOutput> {
  const instance = schema.instance(INSTANCE_ID);
  const bare = instance.table(TABLES.bare);
  const indexed = instance.table(TABLES.indexed);
  const reviews = instance.table(TABLES.reviews);
  const shelves = instance.table(TABLES.shelves);
  const notes = instance.table(TABLES.notes);
  const small = schema.instance(SMALL_INSTANCE_ID);
  await Promise.all([
    bare.delete().run(),
    indexed.delete().run(),
    reviews.delete().run(),
    shelves.delete().run(),
    notes.delete().run(),
    small.table(TABLES.bare).delete().run(),
    small.table(TABLES.notes).delete().run(),
  ]);
  await Fill(
    (rows) => small.table(TABLES.bare).insert(rows).run(),
    SMALL_ROWS,
    Book,
  );
  await Fill(
    (rows) => small.table(TABLES.notes).insert(rows).run(),
    SMALL_ROWS,
    Note,
  );
  const fillMs = {
    [TABLES.bare]: await Fill(
      (rows) => bare.insert(rows).run(),
      settings.rows,
      Book,
    ),
    [TABLES.indexed]: await Fill(
      (rows) => indexed.insert(rows).run(),
      settings.rows,
      Book,
    ),
    [TABLES.reviews]: await Fill(
      (rows) => reviews.insert(rows).run(),
      settings.rows,
      Review,
    ),
    [TABLES.shelves]: await Fill(
      (rows) => shelves.insert(rows).run(),
      settings.rows,
      Shelf,
    ),
    [TABLES.notes]: await Fill(
      (rows) => notes.insert(rows).run(),
      settings.rows,
      Note,
    ),
  };
  const counts = {
    [TABLES.bare]: await bare.count().run(),
    [TABLES.indexed]: await indexed.count().run(),
    [TABLES.reviews]: await reviews.count().run(),
    [TABLES.shelves]: await shelves.count().run(),
    [TABLES.notes]: await notes.count().run(),
  };
  await FillLog(settings);
  return {
    mode: "seed",
    backend: settings.backend,
    rows: settings.rows,
    fillMs,
    counts,
  };
}

function Matches(
  answer: readonly string[],
  expected: readonly string[],
): boolean {
  return (
    answer.length === expected.length &&
    answer.every((id, at) => id === expected[at])
  );
}

async function Answer(
  query: OpenQuery,
): Promise<{ ms: number; answer: string[] }> {
  const started = performance.now();
  const fingerprint = await query.run();
  const ms = performance.now() - started;
  return { ms, answer: fingerprint() };
}

async function Time(
  query: QueryCase,
  settings: RunSettings,
): Promise<CaseTimings> {
  const expected = query.expected(settings.rows);
  const timings: number[] = [];
  let first: string[] | undefined;
  let wrongRuns = 0;
  let opened: OpenQuery | undefined;
  try {
    opened = await query.open(Tables(query.indexed, settings.rows));
    for (let warmup = 0; warmup < WARMUPS; warmup++) {
      const { answer } = await Answer(opened);
      first ??= answer;
    }
    const started = performance.now();
    while (
      timings.length < settings.runs &&
      (timings.length < MIN_RUNS ||
        performance.now() - started < settings.budgetMs)
    ) {
      const { ms, answer } = await Answer(opened);
      timings.push(ms);
      if (!Matches(answer, expected)) {
        wrongRuns++;
      }
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : THROWN;
    return {
      id: query.id,
      timings,
      answer: first ?? [],
      expected,
      wrongRuns,
      error,
    };
  } finally {
    await opened?.close();
  }
  return { id: query.id, timings, answer: first ?? [], expected, wrongRuns };
}

/** Runs one query `runs` times between two quiet gaps, so the server's log of them stands apart. */
async function Capture(
  query: QueryCase,
  settings: RunSettings,
): Promise<CaseCapture> {
  const runs = settings.runs;
  let startedAt = Now();
  let opened: OpenQuery | undefined;
  try {
    opened = await query.open(Tables(query.indexed, settings.rows));
    await sleep(CAPTURE_GAP_MS);
    startedAt = Now();
    for (let run = 0; run < runs; run++) {
      await Answer(opened);
    }
    return { id: query.id, runs, startedAt, endedAt: Now() };
  } catch (err) {
    const error = err instanceof Error ? err.message : THROWN;
    return { id: query.id, runs, startedAt, endedAt: Now(), error };
  } finally {
    await sleep(CAPTURE_GAP_MS);
    await opened?.close();
  }
}

async function Execute(settings: RunSettings): Promise<RunOutput> {
  await schema.createInstance(INSTANCE_ID).run();
  await schema.createInstance(SMALL_INSTANCE_ID).run();
  if (settings.mode === "seed") {
    return Seed(settings);
  }
  const cases = QueryCases();
  if (settings.mode === "capture") {
    const statements =
      settings.backend === "sqlite" ? LogStatements() : undefined;
    const captures: CaseCapture[] = [];
    for (const query of cases) {
      captures.push(await Capture(query, settings));
    }
    return {
      mode: "capture",
      backend: settings.backend,
      cases: captures,
      statements,
    };
  }
  const timed: CaseTimings[] = [];
  for (const query of cases) {
    timed.push(await Time(query, settings));
  }
  return { mode: "measure", backend: settings.backend, cases: timed };
}

/** What a run left out: a table seeded with another row count, or a query it never ran. */
function Gaps(output: RunOutput, settings: RunSettings): string[] {
  if (output.mode === "seed") {
    return Object.entries(output.counts)
      .filter(([, count]) => count !== settings.rows)
      .map(([table, count]) => `${table} holds ${count} rows`);
  }
  const ran = new Set(output.cases.map((query) => query.id));
  return QueryCases()
    .filter((query) => !ran.has(query.id))
    .map((query) => `${query.id} did not run`);
}

describe("the benchmark", function () {
  this.timeout(0);

  it("runs the mode the orchestrator asked for and writes its output", async () => {
    const settings = ReadRunSettings();
    const output = await Execute(settings);
    writeFileSync(settings.output, JSON.stringify(output));
    expect(Gaps(output, settings)).to.deep.equal([]);
  });
});
