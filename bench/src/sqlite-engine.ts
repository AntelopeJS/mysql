import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { INDEXES } from "./dataset";
import {
  DistinctTexts,
  InWindow,
  PerRun,
  Shortened,
  type CasePlan,
  type Engine,
  type StatementPlan,
} from "./engine";
import type { CaptureOutput } from "./results";

const DECLARED: readonly string[] = Object.values(INDEXES);
const STATEMENT = /^\s*(SELECT|WITH|INSERT|UPDATE|DELETE)/i;
/** A function the module registers on its own connections, which a plan needs only the name of. */
const REGISTERED = /\bajs_\w+(?=\()/g;
/** A step that reads a table or an index: how, what, and through which index. */
const READ =
  /^(SCAN|SEARCH) (?!CONSTANT)(\S+)(?: USING (?:COVERING )?INDEX (\S+))?/;
const INDENT = "  ";

/** A step of a plan: what it does, and how deep it is nested. */
interface Step {
  readonly detail: string;
  readonly depth: number;
}

function Access(steps: readonly Step[]): string[] {
  return steps.flatMap(({ detail }) => {
    const [, kind, table, index] = READ.exec(detail) ?? [];
    return kind ? [`${kind} ${index ?? table}`] : [];
  });
}

/** The declared index a physical index backs: the module names it `<table>__<index>`. */
function DeclaredIndexes(steps: readonly Step[]): string[] {
  const names = steps.flatMap(({ detail }) => {
    const index = READ.exec(detail)?.[3];
    return DECLARED.filter((declared) => index?.endsWith(`__${declared}`));
  });
  return [...new Set(names)];
}

/** A database in a file, which each `ajs` run opens in its own process. */
export class SqliteEngine implements Engine {
  public readonly id = "sqlite" as const;
  public readonly backend = "sqlite" as const;
  public readonly image = "node:sqlite";
  readonly #file: string;

  public constructor(private readonly folder: string) {
    this.#file = path.join(folder, "bench.db");
  }

  public async start(): Promise<void> {
    rmSync(this.folder, { recursive: true, force: true });
    mkdirSync(this.folder, { recursive: true });
  }

  public url(): string {
    return `sqlite:${this.#file}`;
  }

  public digest(): string {
    return `node:sqlite of Node ${process.version}`;
  }

  public async version(): Promise<string> {
    return `SQLite ${process.versions.sqlite}`;
  }

  /** The module states the statistics itself, whatever the rows, so there is nothing to gather. */
  public async analyze(): Promise<void> {}

  public async indexedTableDdl(): Promise<string> {
    return this.#opened((database) =>
      database
        .prepare(
          "SELECT sql FROM sqlite_schema WHERE tbl_name LIKE '%books_indexed' AND sql IS NOT NULL ORDER BY type DESC, name",
        )
        .all()
        .map((row) => String(row.sql))
        .join(";\n"),
    );
  }

  public async capture(run: () => Promise<CaptureOutput>): Promise<CasePlan[]> {
    const output = await run();
    const logged = (output.statements ?? []).filter(({ text }) =>
      STATEMENT.test(text),
    );
    return this.#opened((database) =>
      output.cases.map((window) => {
        const statements = InWindow(logged, window);
        return {
          id: window.id,
          statements: DistinctTexts(statements).map((text) =>
            Planned(database, text),
          ),
          serverMs: PerRun(statements, window.runs, ({ serverMs }) => serverMs),
          rowsExamined: [],
          logged: statements.length,
        };
      }),
    );
  }

  public async stop(): Promise<void> {
    rmSync(this.folder, { recursive: true, force: true });
  }

  #opened<T>(read: (database: DatabaseSync) => T): T {
    const database = new DatabaseSync(this.#file);
    try {
      return read(database);
    } finally {
      database.close();
    }
  }
}

function Steps(database: DatabaseSync, text: string): Step[] {
  for (const name of new Set(text.match(REGISTERED))) {
    database.function(name, { deterministic: true, varargs: true }, () => null);
  }
  const depths = new Map([[0, -1]]);
  return database
    .prepare(`EXPLAIN QUERY PLAN ${text}`)
    .all()
    .map((row) => {
      const depth = (depths.get(Number(row.parent)) ?? -1) + 1;
      depths.set(Number(row.id), depth);
      return { detail: String(row.detail), depth };
    });
}

function Planned(database: DatabaseSync, text: string): StatementPlan {
  const steps = Steps(database, text);
  return {
    text,
    plan: [
      "EXPLAIN QUERY PLAN",
      ...steps.map(({ detail, depth }) =>
        Shortened(`${INDENT.repeat(depth)}${detail}`),
      ),
    ].join("\n"),
    indexes: DeclaredIndexes(steps),
    access: Access(steps),
  };
}
