import type { ResolvedOptions } from "../../../config";
import type { Driver, Heard } from "../../../driver";
import { Logger } from "../../../logger";
import { Connections } from "../../connections";
import { SqlServerOf } from "..";
import {
  ConfigurationOf,
  DEFAULT_CONNECTION_LIMIT,
  type SqlServerPoolSettings,
} from "../options";
import { Client } from "./client";
import { type Shared, SqlServerConnection } from "./connection";
import { type Answer, Run } from "./requests";
import { Watch } from "./watch";

/** The first compatibility level whose databases read JSON, that of SQL Server 2016. */
const READS_JSON = 130;
/** The first compatibility level whose databases know regular expressions, that of SQL Server 2025. */
const READS_PATTERNS = 170;

/** The Standard and Express editions build an index only while no one writes to its table. */
const OFFLINE_EDITIONS: ReadonlySet<number> = new Set([2, 4]);

/** How long the module waits for a database to be told to keep versions, which waits for its open transactions. */
const SETTING_MS = 10_000;

const SNAPSHOTS_REFUSED =
  "reads wait for the writes that are open, since the database keeps no versions of its rows: have its owner run ALTER DATABASE CURRENT SET ALLOW_SNAPSHOT_ISOLATION ON";

/** The state of a database whose reads may ask for a snapshot. Before it, while the setting waits for open transactions, such a read fails. */
const SNAPSHOTS_ON = 1;

/** What the server and its database are, which the statements the module sends depend on. */
interface Facts {
  readonly edition: number;
  readonly level: number;
  /** Whether a plain read sees the last committed version of each row. */
  readonly readsCommitted: boolean;
  /** Whether a read may ask for a snapshot. */
  readonly allowsSnapshots: boolean;
}

const FACTS =
  "SELECT CAST(SERVERPROPERTY('EngineEdition') AS int) AS edition, d.compatibility_level AS level, d.is_read_committed_snapshot_on AS reads_committed, d.snapshot_isolation_state AS snapshot_state FROM sys.databases AS d WHERE d.database_id = DB_ID()";

function Ask(client: Client, text: string, timeoutMs = 0): Promise<Answer> {
  return Run(
    client.native,
    { sql: text, args: [] },
    { isBatch: true, timeoutMs },
  );
}

async function FactsOf(client: Client): Promise<Facts> {
  const {
    rows: [row],
  } = await Ask(client, FACTS);
  const read = (column: string) => Number(row?.get(column));
  return {
    edition: read("edition"),
    level: read("level"),
    readsCommitted: read("reads_committed") === 1,
    allowsSnapshots: read("snapshot_state") === SNAPSHOTS_ON,
  };
}

/**
 * Has a database the module owns tables in keep the versions of its rows, where the account may. Two
 * processes that start together both ask, and the server takes one at a time, so a refusal counts
 * only where the setting is still off.
 */
async function AllowSnapshots(client: Client): Promise<boolean> {
  try {
    await Ask(
      client,
      "ALTER DATABASE CURRENT SET ALLOW_SNAPSHOT_ISOLATION ON",
      SETTING_MS,
    );
    return true;
  } catch (error) {
    const { allowsSnapshots } = await FactsOf(client);
    if (!allowsSnapshots) {
      Logger.Warn(SNAPSHOTS_REFUSED, error);
    }
    return allowsSnapshots;
  }
}

function AssertReadsJson({ level }: Facts): void {
  if (level < READS_JSON) {
    throw new Error(
      `the database runs at compatibility level ${level}, and SQL Server reads JSON from ${READS_JSON} on: have its owner run ALTER DATABASE CURRENT SET COMPATIBILITY_LEVEL = ${READS_JSON}`,
    );
  }
}

/**
 * Opens a pool, asks the server what it is and settles the dialect by the answer. The first
 * connection stays in the pool.
 */
export async function Open({
  mode,
  url,
  pool: settings,
  statementTimeoutMs = 0,
  changePollIntervalMs,
}: ResolvedOptions<SqlServerPoolSettings>): Promise<Driver> {
  const open = () =>
    Client.Open(ConfigurationOf(url, settings), {
      failed: (error) =>
        Logger.Warn("a pooled SQL Server connection failed", error),
    });
  const connections = new Connections(
    open,
    settings.connectionLimit ?? DEFAULT_CONNECTION_LIMIT,
  );
  const first = await connections.take();
  let facts: Facts;
  let readsSnapshots: boolean;
  try {
    facts = await FactsOf(first);
    AssertReadsJson(facts);
    readsSnapshots =
      !facts.readsCommitted &&
      (facts.allowsSnapshots ||
        (mode === "owned" && (await AllowSnapshots(first))));
  } catch (error) {
    connections.give(first, false);
    throw error;
  }
  connections.give(first, true);
  const heards = new Set<Heard>();
  const shared: Shared = {
    statementTimeoutMs,
    readsSnapshots,
    committed: () => {
      for (const heard of heards) {
        setImmediate(heard);
      }
    },
  };
  return {
    dialect: SqlServerOf({
      online: !OFFLINE_EDITIONS.has(facts.edition),
      matchesPatterns: facts.level >= READS_PATTERNS,
    }),
    poolAdvice: "Raise pool.connectionLimit, or close the cursors left open",
    acquire: async () => {
      const client = await connections.take();
      return new SqlServerConnection(client, shared, (isUsable) =>
        connections.give(client, isUsable),
      );
    },
    listen: async (_channel, heard) => {
      heards.add(heard);
      const stop = await Watch(open, changePollIntervalMs, heard);
      return async () => {
        heards.delete(heard);
        await stop();
      };
    },
    end: () => connections.close(),
  };
}
