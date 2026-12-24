import { mkdirSync, statSync } from "node:fs";
import path from "node:path";

import type { ResolvedOptions } from "../../../config";
import type { Driver, Heard, StatementRunner } from "../../../driver";
import { Bind } from "../../../statement";
import { sqlite } from "..";
import {
  DEFAULT_CONNECTION_LIMIT,
  LocationOf,
  type Location,
  LockTimeoutMs,
  type SqlitePoolSettings,
} from "../options";
import { SPELLING } from "../spelling";
import { Connections } from "../../connections";
import {
  RunAlone,
  type Shared,
  SqliteConnection,
  Unblocked,
} from "./connection";
import { Handle } from "./handle";
import { Watch } from "./watch";
import { WriteQueue } from "./write-queue";

/**
 * The schema id of a database the module does not own: its file's name without the extension. Such a
 * file is there already, since SQLite would make an empty one of a path that names nothing.
 */
function ExternalSchema(location: Location): string {
  if (location.kind === "memory") {
    throw new Error(
      'mode "external" reads a database that already exists, and one in memory is empty when it opens: name its file in the url',
    );
  }
  statSync(location.file);
  return path.parse(location.file).name;
}

/** A database, the connection its lone statements share, and the turn its writers take. */
interface Database {
  readonly main: Handle;
  readonly writes: WriteQueue;
}

/**
 * The database in memory. It lives as long as the process, so a module that connects again, as one
 * that reloads does, finds its tables and rows.
 */
let memory: Database | undefined;

function Memory(location: Location): Database {
  memory ??= { main: new Handle(location), writes: new WriteQueue() };
  return memory;
}

/** How to open one more connection, which waits for a process that is making the file a WAL one. */
type Opening = () => Promise<Handle>;

function OpeningOf(
  location: Location,
  schema: string | undefined,
  lockTimeoutMs: number,
): Opening {
  return () => Unblocked(() => new Handle(location, schema), lockTimeoutMs);
}

/**
 * Opens the database, making the file and its folder where there are none.
 *
 * SQLite runs in this process: a statement answers before the call that asked for it returns. So the
 * statements that hold nothing between two calls share one connection, and a transaction or a cursor
 * takes one of its own. A database in memory has one connection in all.
 */
export async function Open({
  mode,
  url,
  pool: settings,
  changePollIntervalMs,
}: ResolvedOptions<SqlitePoolSettings>): Promise<Driver> {
  const location = LocationOf(url);
  const isSingle = location.kind === "memory";
  const schema = mode === "external" ? ExternalSchema(location) : undefined;
  if (location.kind === "file" && schema === undefined) {
    mkdirSync(path.dirname(location.file), { recursive: true });
  }
  const lockTimeoutMs = LockTimeoutMs(settings);
  const open = OpeningOf(location, schema, lockTimeoutMs);
  const { main, writes } =
    location.kind === "memory"
      ? Memory(location)
      : { main: await open(), writes: new WriteQueue() };
  const heards = new Set<Heard>();
  const shared: Shared = {
    writes,
    lockTimeoutMs,
    isSingle,
    committed: () => {
      for (const heard of heards) {
        setImmediate(heard);
      }
    },
  };
  const connections = new Connections(
    () => (isSingle ? Promise.resolve(main) : open()),
    settings.connectionLimit ?? DEFAULT_CONNECTION_LIMIT,
  );
  const alone: StatementRunner = {
    read: (statement) =>
      RunAlone(shared, Bind(statement, SPELLING), (bound) => main.rows(bound)),
    write: (statement) =>
      RunAlone(shared, Bind(statement, SPELLING), (bound) => main.run(bound)),
  };
  return {
    dialect: sqlite,
    poolAdvice: "Raise pool.connectionLimit, or close the cursors left open",
    acquire: async () => {
      const handle = await connections.take();
      return new SqliteConnection(handle, shared, (isUsable) =>
        connections.give(handle, isUsable),
      );
    },
    idle: () => alone,
    listen: async (_channel, heard) => {
      heards.add(heard);
      const stop = isSingle
        ? undefined
        : Watch(main, changePollIntervalMs, heard);
      return () => {
        heards.delete(heard);
        stop?.();
        return Promise.resolve();
      };
    },
    end: () => {
      connections.close();
      main.close();
      return Promise.resolve();
    },
  };
}
