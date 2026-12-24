import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { Exec, RunningContainers } from "./docker";
import type { Engine } from "./engine";
import { Fields, IsString } from "./guard";
import { MARIADB, MySqlEngine } from "./mysql-engine";
import { PostgresEngine } from "./postgres-engine";
import { QueryCases } from "./queries";
import {
  IsBenchRecord,
  type BenchRecord,
  type BenchSettings,
  type EngineRecord,
  type RoundRecord,
} from "./record";
import { WriteReport } from "./report";
import { SqliteEngine } from "./sqlite-engine";
import { SqlServerEngine } from "./sqlserver-engine";
import {
  IsRunOutput,
  type CaptureOutput,
  type MeasureOutput,
  type RunOutput,
  type SeedOutput,
} from "./results";
import {
  ENV,
  PublishedModule,
  REPOSITORY,
  type Backend,
  type PublishedBackend,
  type RunMode,
} from "./settings";

const BENCH_ROOT = path.resolve(__dirname, "..");
const OUTPUT = path.join(BENCH_ROOT, "out");
const AJS = path.resolve(BENCH_ROOT, "..", "node_modules", ".bin", "ajs");
const LOG_TAIL_LINES = 40;

const DEFAULTS: BenchSettings = {
  rows: 100_000,
  rounds: 5,
  runs: 20,
  budgetMs: 8000,
  captureRuns: 5,
};

function Setting(name: string, fallback: number): number {
  const raw = Object.hasOwn(process.env, name) ? process.env[name] : undefined;
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function ReadSettings(): BenchSettings {
  return {
    rows: Setting("BENCH_ROWS", DEFAULTS.rows),
    rounds: Setting("BENCH_ROUNDS", DEFAULTS.rounds),
    runs: Setting("BENCH_RUNS", DEFAULTS.runs),
    budgetMs: Setting("BENCH_BUDGET_MS", DEFAULTS.budgetMs),
    captureRuns: Setting("BENCH_CAPTURE_RUNS", DEFAULTS.captureRuns),
  };
}

function Progress(message: string): void {
  if (process.env.BENCH_VERBOSE) {
    process.stdout.write(`${new Date().toISOString()} ${message}\n`);
  }
}

/** Every engine, or the ones `BENCH_ENGINES` lists by id, comma separated. */
function Engines(): Engine[] {
  const prefix = process.env.BENCH_CONTAINER_PREFIX ?? "ajs-sql-bench";
  const engines = [
    new PostgresEngine(
      "postgres-18",
      "postgres:18-alpine",
      `${prefix}-postgres-18`,
    ),
    new MySqlEngine("mysql-8.4", "mysql:8.4", `${prefix}-mysql-84`),
    new MySqlEngine("mysql-9.7", "mysql:9.7", `${prefix}-mysql-97`),
    new MySqlEngine(
      "mariadb-11.8",
      "mariadb:11.8",
      `${prefix}-mariadb-118`,
      MARIADB,
    ),
    new MySqlEngine(
      "mariadb-12.3",
      "mariadb:12.3",
      `${prefix}-mariadb-123`,
      MARIADB,
    ),
    new SqliteEngine(path.join(OUTPUT, "sqlite")),
    new SqlServerEngine(
      "sqlserver-2022",
      "mcr.microsoft.com/mssql/server:2022-latest",
      `${prefix}-sqlserver-2022`,
    ),
  ];
  const wanted = process.env.BENCH_ENGINES?.split(",");
  const unknown = wanted?.find((id) =>
    engines.every((engine) => engine.id !== id),
  );
  if (unknown !== undefined) {
    throw new Error(`BENCH_ENGINES names no engine ${unknown}`);
  }
  return engines.filter((engine) => wanted?.includes(engine.id) ?? true);
}

/** A built module that serves a family, and what the report calls it. */
interface Module {
  readonly folder: string;
  readonly title: string;
}

const BASE_VARIABLES: Readonly<Record<PublishedBackend, string>> = {
  mysql: "BENCH_BASE_MYSQL",
  postgres: "BENCH_BASE_POSTGRES",
};

function Revision(folder: string): string {
  return Exec("git", ["-C", folder, "rev-parse", "--short", "HEAD"]).trim();
}

function PackageVersion(folder: string): string {
  const manifest: unknown = JSON.parse(
    readFileSync(path.join(folder, "package.json"), "utf8"),
  );
  if (!IsManifest(manifest)) {
    throw new Error(`${folder} holds no named, versioned package.json`);
  }
  return `${manifest.name} ${manifest.version}`;
}

const IsManifest = Fields<{ name: string; version: string }>({
  name: IsString,
  version: IsString,
});

/** The base of a family: the checkout its variable names, else the published module it replaces. */
function BaseOf(backend: PublishedBackend): Module {
  const checkout = process.env[BASE_VARIABLES[backend]];
  const folder = checkout ? path.resolve(checkout) : PublishedModule(backend);
  if (!existsSync(path.join(folder, "dist", "index.js"))) {
    throw new Error(`the ${backend} base ${folder} holds no dist/index.js`);
  }
  const version = PackageVersion(folder);
  return {
    folder,
    title: checkout ? `${version} at ${Revision(folder)}` : version,
  };
}

let runCount = 0;

/**
 * One `ajs module test` of the bench module against one engine, answering what it wrote, on this
 * repository's module or on `base`.
 */
async function RunAjs(
  engine: Engine,
  mode: RunMode,
  settings: BenchSettings,
  runs: number,
  base?: Module,
): Promise<RunOutput> {
  runCount++;
  const label = `${String(runCount).padStart(3, "0")}-${engine.id}-${mode}${base ? "-base" : ""}`;
  const output = path.join(OUTPUT, `${label}.json`);
  const log = path.join(OUTPUT, `${label}.log`);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    [ENV.backend]: engine.backend,
    [ENV.url]: engine.url(),
    [ENV.mode]: mode,
    [ENV.output]: output,
    [ENV.rows]: String(settings.rows),
    [ENV.runs]: String(runs),
    [ENV.budgetMs]: String(settings.budgetMs),
    [ENV.module]: base?.folder ?? REPOSITORY,
  };
  const failure = await new Promise<Error | undefined>((resolve) => {
    execFile(
      AJS,
      ["module", "test", "."],
      { cwd: BENCH_ROOT, env, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        writeFileSync(log, `${stdout}\n${stderr}`);
        resolve(err ?? undefined);
      },
    );
  });
  if (failure) {
    const tail = readFileSync(log, "utf8")
      .split("\n")
      .slice(-LOG_TAIL_LINES)
      .join("\n");
    throw new Error(
      `${label} failed (${failure.message}); log ${log}:\n${tail}`,
    );
  }
  const parsed: unknown = JSON.parse(readFileSync(output, "utf8"));
  if (!IsRunOutput(parsed)) {
    throw new Error(`${label} wrote no run output to ${output}`);
  }
  return parsed;
}

function IsSeed(output: RunOutput): output is SeedOutput {
  return output.mode === "seed";
}

function IsCapture(output: RunOutput): output is CaptureOutput {
  return output.mode === "capture";
}

function IsMeasure(output: RunOutput): output is MeasureOutput {
  return output.mode === "measure";
}

async function Seeded(
  engine: Engine,
  settings: BenchSettings,
): Promise<SeedOutput> {
  const output = await RunAjs(engine, "seed", settings, 1);
  if (
    !IsSeed(output) ||
    Object.values(output.counts).some((count) => count !== settings.rows)
  ) {
    throw new Error(
      `${engine.id} seeded another row count than ${settings.rows}`,
    );
  }
  return output;
}

async function Captured(
  engine: Engine,
  settings: BenchSettings,
  base?: Module,
) {
  return engine.capture(async () => {
    const output = await RunAjs(
      engine,
      "capture",
      settings,
      settings.captureRuns,
      base,
    );
    if (!IsCapture(output)) {
      throw new Error(`${engine.id} answered no capture`);
    }
    return output;
  });
}

async function Measured(
  engine: Engine,
  settings: BenchSettings,
  round: number,
  base?: Module,
): Promise<RoundRecord> {
  const loadAverage = readFileSync("/proc/loadavg", "utf8").trim();
  const containers = RunningContainers();
  const output = await RunAjs(engine, "measure", settings, settings.runs, base);
  if (!IsMeasure(output)) {
    throw new Error(`${engine.id} answered no measurement`);
  }
  return {
    round,
    engine: engine.id,
    loadAverage,
    containers,
    cases: output.cases,
    base: base !== undefined,
  };
}

/** The modules a round measures back to back on an engine, alternating which goes first. */
function Sides(
  base: Module | undefined,
  round: number,
): (Module | undefined)[] {
  if (!base) {
    return [undefined];
  }
  return round % 2 === 0 ? [base, undefined] : [undefined, base];
}

/** Each round starts on the next engine, so warm-up and drift favour none of them. */
function RoundOrder(engines: readonly Engine[], round: number): Engine[] {
  return engines.map((_, at) => engines[(at + round) % engines.length]);
}

function Machine() {
  const cpu = os.cpus()[0]?.model ?? "unknown";
  return {
    cpu,
    cores: os.cpus().length,
    memoryGb: Math.round(os.totalmem() / 1024 ** 3),
    kernel: `${os.type()} ${os.release()}`,
    node: process.version,
    docker: Exec("docker", [
      "version",
      "--format",
      "{{.Server.Version}}",
    ]).trim(),
  };
}

/** Where the report goes: a run of every engine against the published modules replaces the committed one. */
function Destination(): string {
  const partial =
    process.env.BENCH_ENGINES !== undefined ||
    Object.values(BASE_VARIABLES).some((name) => process.env[name]);
  return partial ? OUTPUT : BENCH_ROOT;
}

async function Main(): Promise<void> {
  const settings = ReadSettings();
  const startedAt = new Date().toISOString();
  mkdirSync(OUTPUT, { recursive: true });
  const engines = Engines();
  const bases: Partial<Record<Backend, Module>> = {
    mysql: BaseOf("mysql"),
    postgres: BaseOf("postgres"),
  };
  try {
    Progress("starting servers");
    await Promise.all(engines.map((engine) => engine.start()));
    Progress("seeding");
    const seeds = await Promise.all(
      engines.map((engine) => Seeded(engine, settings)),
    );
    const records: EngineRecord[] = [];
    for (const [at, engine] of engines.entries()) {
      const base = bases[engine.backend];
      await engine.analyze();
      Progress(`capturing ${engine.id}`);
      records.push({
        id: engine.id,
        image: engine.image,
        digest: engine.digest(),
        version: await engine.version(),
        indexedTableDdl: await engine.indexedTableDdl(),
        seed: seeds[at],
        plans: await Captured(engine, settings),
        base: base?.title,
        basePlans: base ? await Captured(engine, settings, base) : [],
      });
    }
    const rounds: RoundRecord[] = [];
    for (let round = 0; round < settings.rounds; round++) {
      for (const engine of RoundOrder(engines, round)) {
        for (const base of Sides(bases[engine.backend], round)) {
          Progress(`round ${round + 1}: ${engine.id}${base ? " base" : ""}`);
          rounds.push(await Measured(engine, settings, round, base));
        }
      }
    }
    const record: BenchRecord = {
      startedAt,
      finishedAt: new Date().toISOString(),
      machine: Machine(),
      settings,
      cases: QueryCases().map(
        ({ id, kind, question, form, call, indexed }) => ({
          id,
          kind,
          question,
          form,
          call: call(indexed),
          indexed,
        }),
      ),
      engines: records,
      rounds,
      revision: Revision(REPOSITORY),
    };
    writeFileSync(path.join(OUTPUT, "record.json"), JSON.stringify(record));
    WriteReport(record, Destination());
  } finally {
    if (!process.env.BENCH_KEEP_SERVERS) {
      await Promise.all(engines.map((engine) => engine.stop()));
    }
  }
}

/** Writes the report again from the last run's record, measuring nothing. */
function ReportOnly(): void {
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(OUTPUT, "record.json"), "utf8"),
  );
  if (!IsBenchRecord(parsed)) {
    throw new Error("out/record.json holds no benchmark record");
  }
  WriteReport(parsed, Destination());
}

const run = process.argv.includes("--report") ? async () => ReportOnly() : Main;

run().catch((err: unknown) => {
  process.stderr.write(
    `${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exitCode = 1;
});
