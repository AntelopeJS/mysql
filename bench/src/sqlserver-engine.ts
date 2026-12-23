import { Connection, Request } from "tedious";

import { INDEXES } from "./dataset";
import {
  Exec,
  ImageDigest,
  PublishedPort,
  RemoveContainer,
  StartContainer,
  WaitReady,
} from "./docker";
import {
  DistinctTexts,
  InWindow,
  PerRun,
  Shortened,
  type CasePlan,
  type Engine,
  type EngineId,
  type LoggedStatement,
  type StatementPlan,
} from "./engine";
import type { CaptureOutput } from "./results";

const PORT = 1433;
const PASSWORD = "Bench-sql-server-1";
const DATABASE = "bench";
const MEMORY_MB = "2048";
const READY = "Recovery is complete";
const DECLARED: readonly string[] = Object.values(INDEXES);
const STATEMENT = /\b(SELECT|INSERT|UPDATE|DELETE|MERGE)\b/i;
const SESSION = "bench_requests";
const LOG = "/var/opt/mssql/log/bench_requests";
const INDENT = "  ";
/** What the server calls the column of a plan it answers beside a statement's rows. */
const PLAN_COLUMN = /XML Showplan$/;
/** A read the module takes a snapshot for, which no transaction may be open around. */
const READS_SNAPSHOT = "ISOLATION LEVEL SNAPSHOT";

type Cell = string | number | boolean | Date | Buffer | null;
type Cells = Readonly<Record<string, Cell>>;

/** A column of a row as `tedious` hands it over. */
interface ReceivedColumn {
  readonly metadata: { readonly colName: string };
  readonly value: Cell;
}

function Opened(port: number, database: string): Promise<Connection> {
  const connection = new Connection({
    server: "127.0.0.1",
    authentication: {
      type: "default",
      options: { userName: "sa", password: PASSWORD },
    },
    options: {
      port,
      database,
      trustServerCertificate: true,
      requestTimeout: 0,
    },
  });
  return new Promise((resolve, reject) => {
    connection.connect((error) => {
      if (error) {
        reject(error);
      } else {
        resolve(connection);
      }
    });
  });
}

function Answer(connection: Connection, text: string): Promise<Cells[]> {
  return new Promise((resolve, reject) => {
    const rows: Cells[] = [];
    const request = new Request(text, (error) => {
      if (error) {
        reject(error);
      } else {
        resolve(rows);
      }
    });
    request.on("row", (columns: ReceivedColumn[]) => {
      rows.push(
        Object.fromEntries(
          columns.map(({ metadata, value }) => [metadata.colName, value]),
        ),
      );
    });
    connection.execSqlBatch(request);
  });
}

/** An operator of a plan, and how deep it is nested. */
interface Operator {
  readonly name: string;
  readonly depth: number;
  readonly index?: string;
  readonly seek: string;
}

const TAG = /<(\/?)(RelOp|Object|SeekPredicates)\b([^>]*?)(\/?)>/g;

function Attribute(attributes: string, name: string): string | undefined {
  return new RegExp(`\\b${name}="([^"]*)"`).exec(attributes)?.[1];
}

const SOUGHT = /<RangeColumns>.*?\bColumn="([^"]*)"/gs;

/** The operators of a plan in XML, each read of an index with the columns it finds its rows by. */
function Operators(xml: string): Operator[] {
  const operators: Operator[] = [];
  const open: number[] = [];
  for (const {
    0: tag,
    1: closing,
    2: name,
    3: attributes = "",
    index: at,
  } of xml.matchAll(TAG)) {
    const current = open.at(-1);
    if (name === "RelOp" && closing) {
      open.pop();
    } else if (name === "RelOp") {
      operators.push({
        name: Attribute(attributes, "PhysicalOp") ?? "?",
        depth: open.length,
        seek: "",
      });
      open.push(operators.length - 1);
    } else if (current !== undefined && name === "Object" && !closing) {
      const index = Attribute(attributes, "Index")?.replace(/^\[|\]$/g, "");
      operators[current] = { ...operators[current], index };
    } else if (current !== undefined && !closing) {
      const end = xml.indexOf("</SeekPredicates>", at + tag.length);
      const columns = [...xml.slice(at, end).matchAll(SOUGHT)].map(
        ([, column]) => column,
      );
      operators[current] = { ...operators[current], seek: columns.join(", ") };
    }
  }
  return operators;
}

function Rendered({ name, depth, index, seek }: Operator): string {
  const target = index ? ` ${index}` : "";
  const by = seek ? ` (${seek})` : "";
  return Shortened(`${INDENT.repeat(depth)}${name}${target}${by}`);
}

/** A SQL Server in a container, whose requests an extended events session records. */
export class SqlServerEngine implements Engine {
  public readonly backend = "sqlserver" as const;
  private port = 0;

  public constructor(
    public readonly id: EngineId,
    public readonly image: string,
    private readonly container: string,
  ) {}

  public digest(): string {
    return ImageDigest(this.image);
  }

  public async start(): Promise<void> {
    StartContainer(
      this.container,
      this.image,
      PORT,
      {
        ACCEPT_EULA: "Y",
        MSSQL_PID: "Developer",
        MSSQL_MEMORY_LIMIT_MB: MEMORY_MB,
        MSSQL_SA_PASSWORD: PASSWORD,
      },
      [],
    );
    this.port = PublishedPort(this.container, PORT);
    await WaitReady(this.container, () => {
      if (!Exec("docker", ["logs", this.container]).includes(READY)) {
        throw new Error("SQL Server still recovers its databases");
      }
    });
    await this.#ask(`CREATE DATABASE ${DATABASE}`, "master");
  }

  public url(): string {
    return `sqlserver://sa:${PASSWORD}@127.0.0.1:${this.port}/${DATABASE}?trustServerCertificate=true`;
  }

  public async version(): Promise<string> {
    const [row] = await this.#ask(
      "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(40)) AS version",
    );
    return `SQL Server ${String(row.version)}`;
  }

  public async analyze(): Promise<void> {
    await this.#ask("EXEC sp_updatestats");
  }

  public async indexedTableDdl(): Promise<string> {
    const rows = await this.#ask(
      "SELECT i.name AS name, i.type_desc AS kind, STRING_AGG(COL_NAME(k.object_id, k.column_id), ', ') WITHIN GROUP (ORDER BY k.key_ordinal) AS columns FROM sys.indexes AS i JOIN sys.index_columns AS k ON k.object_id = i.object_id AND k.index_id = i.index_id AND k.key_ordinal > 0 WHERE OBJECT_NAME(i.object_id) LIKE '%books[_]indexed' GROUP BY i.name, i.type_desc ORDER BY i.name",
    );
    return rows
      .map(({ name, kind, columns }) => [name, kind, columns].join(" "))
      .join(";\n");
  }

  public async capture(run: () => Promise<CaptureOutput>): Promise<CasePlan[]> {
    await this.#ask(
      `CREATE EVENT SESSION ${SESSION} ON SERVER ADD EVENT sqlserver.rpc_completed (WHERE sqlserver.database_name = N'${DATABASE}') ADD TARGET package0.event_file (SET filename = N'${LOG}', max_file_size = 512) WITH (MAX_DISPATCH_LATENCY = 1 SECONDS, EVENT_RETENTION_MODE = NO_EVENT_LOSS); ALTER EVENT SESSION ${SESSION} ON SERVER STATE = START`,
      "master",
    );
    let output: CaptureOutput;
    try {
      output = await run();
    } finally {
      await this.#ask(
        `ALTER EVENT SESSION ${SESSION} ON SERVER STATE = STOP; DROP EVENT SESSION ${SESSION} ON SERVER`,
        "master",
      );
    }
    const logged = await this.#logged();
    const connection = await Opened(this.port, DATABASE);
    try {
      await Answer(connection, "SET STATISTICS XML ON");
      const plans: CasePlan[] = [];
      for (const window of output.cases) {
        const statements = InWindow(logged, window);
        const explained: StatementPlan[] = [];
        for (const text of DistinctTexts(statements)) {
          explained.push(await Explained(connection, text));
        }
        plans.push({
          id: window.id,
          statements: explained,
          serverMs: PerRun(statements, window.runs, ({ serverMs }) => serverMs),
          rowsExamined: [],
          logged: statements.length,
        });
      }
      return plans;
    } finally {
      connection.close();
    }
  }

  public async stop(): Promise<void> {
    RemoveContainer(this.container);
  }

  /** The requests the last capture recorded, which it then forgets. */
  async #logged(): Promise<LoggedStatement[]> {
    const rows = await this.#ask(
      `SELECT CONVERT(nvarchar(30), e.x.value('(event/@timestamp)[1]', 'datetime2(3)'), 126) AS at, e.x.value('(event/data[@name="duration"]/value)[1]', 'bigint') AS duration, e.x.value('(event/data[@name="statement"]/value)[1]', 'nvarchar(max)') AS statement FROM (SELECT CAST(f.event_data AS xml) AS x FROM sys.fn_xe_file_target_read_file(N'${LOG}*.xel', NULL, NULL, NULL) AS f) AS e ORDER BY 1`,
    );
    Exec("docker", [
      "exec",
      this.container,
      "find",
      "/var/opt/mssql/log",
      "-name",
      "bench_requests*.xel",
      "-delete",
    ]);
    return rows
      .map((row) => ({
        at: Date.parse(`${String(row.at)}Z`),
        text: String(row.statement),
        serverMs: Number(row.duration) / 1000,
      }))
      .filter(({ text }) => STATEMENT.test(text));
  }

  async #ask(text: string, database = DATABASE): Promise<Cells[]> {
    const connection = await Opened(this.port, database);
    try {
      return await Answer(connection, text);
    } finally {
      connection.close();
    }
  }
}

/** Runs the request once more, a write undone after it, since the server plans one by its arguments. */
async function Explained(
  connection: Connection,
  text: string,
): Promise<StatementPlan> {
  const rows = await Answer(
    connection,
    text.includes(READS_SNAPSHOT)
      ? text
      : `BEGIN TRANSACTION; ${text}; ROLLBACK TRANSACTION`,
  );
  const xml = rows
    .flatMap((row) =>
      Object.entries(row).flatMap(([name, value]) =>
        PLAN_COLUMN.test(name) ? [String(value)] : [],
      ),
    )
    .join("");
  const operators = Operators(xml);
  const read = operators.filter(({ index }) => index !== undefined);
  const indexes = read.flatMap(({ index = "" }) =>
    DECLARED.filter((declared) => index.startsWith(declared)),
  );
  return {
    text,
    plan: ["SET STATISTICS XML", ...operators.map(Rendered)].join("\n"),
    indexes: [...new Set(indexes)],
    access: read.map(({ name, index }) => `${name} ${index}`),
  };
}
