import { execFileSync } from "node:child_process";
import {
  existsSync,
  statSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import type { CasePlan, EngineId } from "./engine";
import { Comparison, LoadTable, Pairs, type Pair } from "./compare";
import { ENGINE_TITLES, Ms, Ratio } from "./format";
import { KINDS } from "./queries";
import type { QueryKind } from "./query";
import type { BenchRecord, CaseRecord } from "./record";
import { REPOSITORY } from "./settings";
import {
  BestPostgres,
  Cell,
  EnginesOf,
  Judge,
  OthersOf,
  POSTGRES,
  type CellSummary,
} from "./summary";

const PLANS_FOLDER = "plans";
const FINDINGS = "findings.md";
const RESULTS = "RESULTS.md";
const PLAN_PART_BYTES = 17_000;
/** Tables grow when the formatter pads their cells. */
const TABLE_PART_BYTES = 8000;
const SIZE_CEILING_BYTES = 20_000;
const SQL_WIDTH = 1500;

const KIND_TITLES: Record<QueryKind, string> = {
  filter: "Filter on equality",
  orderBy: "orderBy, then slice(0, 20)",
  lookup: "Lookup from a page of 20 rows",
  get: "Rows by id or by an indexed title",
  group: "Count of the books of each category",
  instance: "The rows of one small instance, read across instances",
  write: "Writes",
  feed: "From a write to its event",
};

function Timing(cell: CellSummary): string {
  if (cell.error !== undefined) {
    return "error";
  }
  return `${Ms(cell.median)} (${Ms(cell.p95)})${cell.correct ? "" : " ✗"}`;
}

function Used(cell: CellSummary): string {
  return cell.indexes.length > 0 ? "yes" : "no";
}

/** Each reason a server is flagged against PostgreSQL, with the servers it holds for unless it holds for all. */
function FlagText(record: BenchRecord, query: CaseRecord): string {
  const others = OthersOf(record);
  const reasons = new Map<string, string[]>();
  const flag = (reason: string, engine: EngineId) =>
    reasons.set(reason, [
      ...(reasons.get(reason) ?? []),
      ENGINE_TITLES[engine],
    ]);
  for (const engine of others) {
    const { flags } = Judge(record, query, engine);
    if (flags.wrong) flag("wrong answer", engine);
    if (flags.slower) flag("> 2× pg", engine);
    if (flags.missesPostgresIndex) flag("misses pg's index", engine);
    if (flags.missesDeclaredIndex) flag("declared index unused", engine);
  }
  const text = [...reasons].map(([reason, titles]) =>
    titles.length === others.length
      ? reason
      : `${reason} (${titles.join(", ")})`,
  );
  if (
    others.length < EnginesOf(record).length &&
    !Cell(record, query.id, POSTGRES).correct
  ) {
    text.push("pg answers wrong");
  }
  return text.join(", ");
}

function KindRows(
  record: BenchRecord,
  kind: QueryKind,
  engines: readonly EngineId[],
  cellsOf: (query: CaseRecord, cells: readonly CellSummary[]) => string[],
): string[] {
  return record.cases
    .filter((query) => query.kind === kind)
    .map((query) => {
      const cells = engines.map((engine) => Cell(record, query.id, engine));
      return `| ${cellsOf(query, cells).join(" | ")} |`;
    });
}

function KindTable(record: BenchRecord, kind: QueryKind): string[] {
  const engines = EnginesOf(record);
  const others = OthersOf(record);
  const titles = engines.map((engine) => ENGINE_TITLES[engine]);
  const ratios = others.map((engine) => `${ENGINE_TITLES[engine]} ÷ pg`);
  return [
    `| query | indexes | ${[...titles, ...ratios].join(" | ")} | pg baseline | index used ${titles.join(" / ")} | flags |`,
    `|---|---|${[...titles, ...ratios].map(() => "---:").join("|")}|---|---|---|`,
    ...KindRows(record, kind, engines, (query, cells) => {
      const best = BestPostgres(record, query);
      return [
        `\`${query.call}\``,
        query.indexed ? "declared" : "none",
        ...cells.map(Timing),
        ...others.map((engine) => Ratio(Judge(record, query, engine).ratio)),
        best
          ? (record.cases.find((other) => other.id === best.id)?.form ?? "–")
          : "–",
        cells.map(Used).join(" / "),
        FlagText(record, query),
      ];
    }),
  ];
}

function ServerTable(record: BenchRecord, kind: QueryKind): string[] {
  const engines = EnginesOf(record);
  const titles = engines.map((engine) => ENGINE_TITLES[engine]);
  return [
    `| case | ${titles.map((title) => `${title} server / client ms`).join(" | ")} | ${titles.map((title) => `${title} rows read`).join(" | ")} | ${titles.map((title) => `${title} round medians`).join(" | ")} |`,
    `|---|${[...titles, ...titles, ...titles].map(() => "---:").join("|")}|`,
    ...KindRows(record, kind, engines, (query, cells) => [
      `\`${query.id}\``,
      ...cells.map((cell) => `${Ms(cell.serverMedian)} / ${Ms(cell.median)}`),
      ...cells.map(({ rowsExamined }) =>
        Number.isNaN(rowsExamined) ? "–" : String(Math.round(rowsExamined)),
      ),
      ...cells.map(
        (cell) =>
          `${Ms(cell.roundMedians[0])}–${Ms(cell.roundMedians[1])} (n=${cell.runs})`,
      ),
    ]),
  ];
}

/** `name (image)` entries counted by image, as `mysql:8.4 ×3`. */
function ByImage(containers: ReadonlySet<string>): string {
  const counts = new Map<string, number>();
  for (const container of containers) {
    const image = /\(([^)]*)\)$/.exec(container)?.[1] ?? container;
    counts.set(image, (counts.get(image) ?? 0) + 1);
  }
  return counts.size === 0
    ? "none"
    : [...counts].map(([image, count]) => `${image} ×${count}`).join(", ");
}

function Environment(record: BenchRecord): string[] {
  const { machine, settings } = record;
  const minutes =
    (Date.parse(record.finishedAt) - Date.parse(record.startedAt)) / 60_000;
  const loads = record.rounds.map((round) =>
    Number(round.loadAverage.split(" ")[0]),
  );
  const others = new Set(
    record.rounds.flatMap((round) =>
      round.containers.filter((name) => !name.includes("bench-")),
    ),
  );
  return [
    `- Machine: ${machine.cpu}, ${machine.cores} cores, ${machine.memoryGb} GB, ${machine.kernel}; Node ${machine.node}; Docker ${machine.docker}.`,
    ...record.engines.map(
      (engine) =>
        `- ${engine.version}: \`${engine.digest}\`. Seeding took ${Object.values(
          engine.seed.fillMs,
        )
          .map((ms) => `${(ms / 1000).toFixed(1)} s`)
          .join(" + ")} through the module.`,
    ),
    `- Run: ${record.startedAt} to ${record.finishedAt}, ${minutes.toFixed(0)} minutes. ${settings.rows} rows per table; ${settings.rounds} rounds; per round and query 2 warm-up runs, then up to ${settings.runs} timed runs, at least 5, within ${settings.budgetMs / 1000} s.`,
    `- Load average when each measured run started: ${Math.min(...loads).toFixed(2)} to ${Math.max(...loads).toFixed(2)}. Other containers on the machine during the runs, by image: ${ByImage(others)}.`,
  ];
}

/** The literals of a statement, which are all that differs between two runs of a query. */
const LITERALS = /'(?:[^'\\]|\\.|'')*'|\b\d+(?:\.\d+)?\b/g;

/** A query's statements, without those that repeat an earlier one with other literals. */
function Distinct(plan: CasePlan | undefined): CasePlan["statements"] {
  const seen = new Set<string>();
  return (plan?.statements ?? []).filter(({ text }) => {
    const template = text.replace(LITERALS, "?");
    const isNew = !seen.has(template);
    seen.add(template);
    return isNew;
  });
}

/** The statements a module sent for one query, each with its plan. */
function Statements(plan: CasePlan | undefined): string[] {
  return Distinct(plan).map((statement) => {
    const { text } = statement;
    const statementText =
      text.length > SQL_WIDTH
        ? `${text.slice(0, SQL_WIDTH)} …(${text.length} chars)`
        : text;
    return [
      "```sql",
      statementText,
      "```",
      "```text",
      statement.plan,
      "```",
    ].join("\n");
  });
}

function Collapsed(title: string, lines: readonly string[]): string {
  return [
    `<details><summary>${title}</summary>`,
    "",
    ...lines,
    "",
    "</details>",
    "",
  ].join("\n");
}

/** The two modules' statements and plans of a query they plan differently, one block for each module. */
function DifferingBlocks(record: BenchRecord, pair: Pair): string[] {
  const server = record.engines.find(({ id }) => id === pair.engine);
  const block = (when: string, plans: readonly CasePlan[] | undefined) =>
    Collapsed(
      `${ENGINE_TITLES[pair.engine]}, <code>${pair.query.id}</code>, ${when}`,
      Statements(plans?.find(({ id }) => id === pair.query.id)),
    );
  return [
    block(`before: ${server?.base}`, server?.basePlans),
    block("after", server?.plans),
  ];
}

/** The files of a report's folder besides `RESULTS.md`, each under the size ceiling. */
class PlanFiles {
  public readonly written: string[] = [];

  public constructor(private readonly folder: string) {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
  }

  /** Writes blocks under one header, split into parts of at most `limit` bytes, and answers the links to them. */
  public write(
    name: string,
    header: string,
    blocks: readonly string[],
    limit = PLAN_PART_BYTES,
  ): string {
    const head = `${header} Back to [RESULTS.md](../${RESULTS}).\n\n`;
    const parts: string[] = [];
    for (const block of blocks) {
      const current = parts.at(-1);
      const joined = `${current ?? ""}${block}\n`;
      if (current === undefined || Buffer.byteLength(head + joined) > limit) {
        parts.push(`${block}\n`);
      } else {
        parts[parts.length - 1] = joined;
      }
    }
    return parts
      .map((part, at) => {
        const file = parts.length > 1 ? `${name}-${at + 1}` : name;
        writeFileSync(path.join(this.folder, `${file}.md`), head + part);
        this.written.push(path.join(PLANS_FOLDER, `${file}.md`));
        return `[${file}](${PLANS_FOLDER}/${file}.md)`;
      })
      .join(", ");
  }
}

/** Writes the plans of the code under test, by server and kind, and a page that links them, and answers the link to it. */
function WritePlans(record: BenchRecord, files: PlanFiles): string {
  const servers = record.engines.map(({ id: engine, plans }) => {
    const links = KINDS.flatMap((kind) => {
      const blocks = plans
        .filter(
          (plan) =>
            record.cases.find((query) => query.id === plan.id)?.kind === kind,
        )
        .map((plan) => {
          const used = plan.statements.flatMap(({ indexes }) => indexes);
          return Collapsed(
            `<code>${plan.id}</code>: declared index ${[...new Set(used)].join(", ") || "not used"}`,
            Statements(plan),
          );
        });
      return blocks.length === 0
        ? []
        : [
            files.write(
              `${engine}-${kind}`,
              `# ${ENGINE_TITLES[engine]}: ${KIND_TITLES[kind]}\n\nThe statements the module sent, from the server's own log, and their plans. One sent again with other values is listed once.`,
              blocks,
            ),
          ];
    });
    return `- ${ENGINE_TITLES[engine]}: ${links.join(", ")}.`;
  });
  const beside = servers.join("\n").replaceAll(`](${PLANS_FOLDER}/`, "](");
  return files.write(
    "statements",
    "# Statements and plans of the code under test\n\nOne page for each server and kind of query.",
    [beside],
  );
}

const METHOD = [
  '- **Data.** Each server holds the books twice, in `books_bare` (no index) and `books_indexed` (indexes `titleFr` on `title.fr` and `internalTitleFr` on `_internal.data.title.fr`), as many reviews, as many shelves of 6 book ids each, and as many notes for the feeds to watch (the row count is in Environment). A second instance holds 100 books and 100 notes in the same tables. A book is written by `toDatabase` from a table class with two `@Localized({ fallbackLocale: "en" })` fields, so `_internal` is `{ meta: {}, data: { title: { fr, en }, summary: { fr, en } } }` as the decorators store it. The book also has a declared `title: { fr, en }` object of its own. Titles are a permutation of the ids, so the title order is not the id order. The code under test inserts every row, and the base reads the same rows.',
  '- **Queries.** A question about a nested field is asked in each form the interface offers: `path` hands `orderBy` or `lookup` the dotted path (or the index name on `books_indexed`), `keys` chains `key()` in an expression, `decorators` is the expression `unlockrequest(LocalizedBook, row, "title", [{ modifier: LocalizationModifier, args: ["fr"] }])` builds, which reads `fr` with `.default()` to `en`. `orderBy` and `lookup` take only names, so the expression forms sort after a `map` and look up through `joinInner`. The other queries read by id, by index, by a list of ids and by instance, group, write, and wait for a feed. *refused* marks a query a module answers with an error.',
  "- **Client time** is the wall time of `await query.run()` in the bench module, in the same `ajs` process as the module under test: compiling, the driver round trip and decoding. For a feed it runs from a write to the arrival of its event. Median and p95 pool every timed run of every round. Each round is a fresh `ajs` process per server and side, and the order of the servers rotates each round.",
  "- **Server time, rows read and plans** come from a separate capture pass of 5 runs per query and side, never from the timed runs. MySQL and MariaDB: the slow log with `long_query_time = 0` (statement time, `rows_examined`), then `EXPLAIN FORMAT=TRADITIONAL` and `EXPLAIN ANALYZE` of the logged text on MySQL, `EXPLAIN EXTENDED` and `ANALYZE` on MariaDB, on a session given the module's own session pin. A write is explained and not run again. PostgreSQL: `auto_explain` with `log_analyze` and `log_timing = off` (executor time; rows read summed over the scan nodes, filtered rows included). SQLite runs in the process of the module: the time of each call into it, then `EXPLAIN QUERY PLAN`. It counts no rows read. SQL Server: an extended events session records each request with the time it took, then `SET STATISTICS XML` runs the recorded text for its plan. It counts no rows read either. *Index used* means a declared index (`titleFr` or `internalTitleFr`) appears in the plan.",
  "- **Correctness.** Every timed run's answer is compared with what the generator says it must be; ✗ marks a cell with any wrong run. The ratio to PostgreSQL divides a median by the fastest **correct** answer PostgreSQL gives to the same question on the same table, in any form; *pg baseline* names that form.",
  "- **Tuning.** `innodb_buffer_pool_size = 1G` and `shared_buffers = 1GB`, and SQL Server may take 2 GB, so every row sits in memory on every server; `ANALYZE` on every table after seeding, except on SQLite, which gathers statistics only when a program asks and the module never does; every other setting is the image default. SQLite keeps its database in a file on the disk that holds the containers. Each `ajs` run connects with the module's defaults.",
];

/** Writes RESULTS.md and the files it links to from a run's record, with the authored findings where the folder holds them. */
export function WriteReport(record: BenchRecord, root: string): void {
  const files = new PlanFiles(path.join(root, PLANS_FOLDER));
  const findings = path.join(root, FINDINGS);
  const [summary = ""] = existsSync(findings)
    ? readFileSync(findings, "utf8").split("\n### ")
    : [];
  const pairs = Pairs(record);
  const kinds = KINDS.filter((kind) =>
    record.cases.some((query) => query.kind === kind),
  );
  const tables = (table: typeof KindTable) =>
    kinds.map((kind) =>
      [`## ${KIND_TITLES[kind]}`, "", ...table(record, kind), ""].join("\n"),
    );
  const differing = pairs.filter((pair) => pair.otherAccess);
  const links = [
    `- What each query asks, and how it is measured: ${files.write("method", "# Method\n\nThe data, the queries and what each figure is.", [METHOD.join("\n")])}.`,
    `- Every server side by side, and each against PostgreSQL: ${files.write(
      "engines",
      "# The servers side by side\n\nMedian (p95) client ms of the code under test on each server, and its ratio to the fastest correct answer PostgreSQL gives to the same question.",
      tables(KindTable),
      TABLE_PART_BYTES,
    )}.`,
    `- Server time, rows read and the spread of the rounds: ${files.write(
      "server",
      "# Server time, rows read and round spread\n\nServer ms is the capture pass's median; client ms is the timed runs' median.",
      tables(ServerTable),
      TABLE_PART_BYTES,
    )}.`,
    `- The load each run started at: ${files.write("load", "# Load average at the start of each run\n\nEach round measured the base and the code under test back to back.", [LoadTable(record).join("\n")])}.`,
    ...(differing.length > 0
      ? [
          `- The plans that differ from the base's: ${files.write(
            "differing",
            "# Plans that differ\n\nThe statements of both modules where one reaches a table through another scan or index than the other.",
            differing.flatMap((pair) => DifferingBlocks(record, pair)),
          )}.`,
        ]
      : []),
    `- The statements and plans of the code under test: ${WritePlans(record, files)}.`,
  ];
  writeFileSync(
    path.join(root, RESULTS),
    [
      "# Benchmark: @antelopejs/sql against the modules it replaces",
      "",
      `Generated by \`pnpm run bench\`.${summary ? ` The findings are authored in [\`${FINDINGS}\`](${FINDINGS}), and their summary is copied in.` : ""}`,
      "",
      "## Environment",
      "",
      ...Environment(record),
      "",
      "## Against the published modules",
      "",
      ...Comparison(record, pairs),
      "## Details",
      "",
      ...links,
      "",
      summary.trim(),
      "",
    ].join("\n"),
  );
  Formatted(root, [RESULTS, ...files.written]);
}

/**
 * Formats the written files as the repository's formatter does, then refuses any that the size
 * check would: a formatted table pads its cells, so the size is checked after formatting.
 */
function Formatted(root: string, files: readonly string[]): void {
  const paths = files.map((file) => path.join(root, file));
  execFileSync(path.join(REPOSITORY, "node_modules", ".bin", "oxfmt"), paths, {
    stdio: "ignore",
  });
  for (const file of paths) {
    const bytes = statSync(file).size;
    if (bytes > SIZE_CEILING_BYTES) {
      throw new Error(
        `${file} is ${bytes} bytes, over the ${SIZE_CEILING_BYTES}-byte ceiling`,
      );
    }
  }
}
