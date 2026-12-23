import { Socket } from "node:net";

import type {
  Probe,
  ProbeAnswer,
  ProbeRefusal,
} from "@antelopejs/interface-database-catalog";
import { Client, DatabaseError } from "pg";

import {
  AnyRead,
  AnyWrite,
  ReadRelationAccess,
} from "../../../implementations/database/relation-access";
import type { Session as CatalogSession } from "../../../session";
import { sql } from "../../../statement";
import { postgres } from "..";
import { Aborted, MessageOf } from "../../probe";
import { CELLS } from "../driver/cells";
import { PreparesOn, ReadRows } from "../driver/statements";
import { OverrideParameters, SslRefusal } from "./parameters";
import { ReadUrl } from "./url";

/** How long a client may take to close before its sockets are shut. */
const CLOSE_GRACE_MS = 250;

const ACCOUNT = sql`SELECT current_user AS role`;

/** Holds the listing to reads, whatever functions the session's `search_path` resolves to. */
const READ_ONLY = sql`BEGIN TRANSACTION READ ONLY`;

/**
 * Whether the role may create a table in the database: in a schema that grants it `CREATE`, or in
 * a schema the database lets it create. `pg_temp_*` and `pg_toast` are left out with the rest of `pg_*`.
 */
const CREATES = sql`SELECT pg_catalog.has_database_privilege(pg_catalog.current_database(), 'CREATE')
    OR EXISTS (
      SELECT 1 FROM pg_catalog.pg_namespace n
      WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'
        AND pg_catalog.has_schema_privilege(n.oid, 'CREATE')
    ) AS creates`;

/** What a server error during the sign-in refuses. Any other code is `other`. */
const REFUSALS = new Map<string, ProbeRefusal>([
  ["28P01", "credentials"],
  ["28000", "host"],
  ["3D000", "database"],
  ["42501", "database-denied"],
]);

const PASSWORD_REQUIRED =
  "the server asks for a password the URL does not give";

/** Thrown instead of answering a password request the URL has no password for. */
class PasswordRequired extends Error {
  constructor() {
    super(PASSWORD_REQUIRED);
  }
}

type SignedIn = Extract<ProbeAnswer, { outcome: "signed-in" }>;

/** A client and every socket it opened, which `pg` does not shut when the server ignores its goodbye. */
interface Line {
  client: Client;
  sockets: Socket[];
}

function Ignore(): void {
  return undefined;
}

function WithholdPassword(): never {
  throw new PasswordRequired();
}

/**
 * Opens a client on `url` as the driver's pool reads it, TLS settings included, except for the
 * parameters `OverrideParameters` sets and the password, which is the URL's own: one it lacks is
 * never filled in from `PGPASSWORD` or `.pgpass`, which would send the probing process's own
 * secret to the host the URL names.
 */
function Open(
  url: string,
  password: string | undefined,
  timeoutMs: number,
): Line {
  const sockets: Socket[] = [];
  const client = new Client({
    connectionString: url,
    connectionTimeoutMillis: timeoutMs,
    types: CELLS,
    stream: () => {
      const socket = new Socket();
      sockets.push(socket);
      return socket;
    },
  });
  OverrideParameters(client, timeoutMs);
  Object.defineProperty(client, "password", {
    configurable: true,
    enumerable: false,
    writable: true,
    value: password || WithholdPassword,
  });
  client.on("error", Ignore);
  return { client, sockets };
}

function Shut(line: Line): void {
  for (const socket of line.sockets) {
    socket.destroy();
  }
}

/**
 * Says goodbye and returns at once. A socket the server has not closed after the grace is shut,
 * and so is every socket at once when `signal` aborts first.
 */
function Close(line: Line, signal: AbortSignal): void {
  if (signal.aborted) {
    Shut(line);
    return;
  }
  const settle = () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", shut);
  };
  const shut = () => {
    settle();
    Shut(line);
  };
  const timer = setTimeout(shut, CLOSE_GRACE_MS);
  timer.unref();
  signal.addEventListener("abort", shut, { once: true });
  line.client.end().then(settle, Ignore);
}

/** The signed-in client as the catalog reads relations on. */
function CatalogOn(client: Client): CatalogSession {
  return {
    dialect: postgres,
    read: (statement) => ReadRows(client, statement),
    prepares: (statement) => PreparesOn(client, statement),
  };
}

/**
 * What the account may do: any relation decides, and none reads. The right to create a table
 * writes too, so an empty database the role may build in is not read-only.
 */
async function Privileges(session: CatalogSession) {
  await session.read(READ_ONLY);
  const rows = await ReadRelationAccess(session, undefined);
  const [may] = await session.read(CREATES);
  return {
    canRead: await AnyRead(session, rows),
    canWrite:
      Number(may.get("creates")) === 1 || (await AnyWrite(session, rows)),
  };
}

function Unanswered(err: Error): ProbeAnswer {
  return { outcome: "unreachable", message: MessageOf(err) };
}

/** A failed sign-in: the server's refusal, a password the server asked for and the URL lacks, or no answer. */
function Refusal(err: Error): ProbeAnswer {
  if (err instanceof DatabaseError) {
    const refusal = (err.code && REFUSALS.get(err.code)) || "other";
    return { outcome: "refused", refusal, message: err.message };
  }
  if (err instanceof PasswordRequired) {
    return {
      outcome: "refused",
      refusal: "sign-in-required",
      message: err.message,
    };
  }
  return Unanswered(err);
}

/** Reads the account and the relations it sees; a server error past the sign-in is `cannot-list`. */
async function Inspect(client: Client): Promise<ProbeAnswer> {
  const session = CatalogOn(client);
  const started = performance.now();
  const answer: SignedIn = {
    outcome: "signed-in",
    latencyMs: 0,
    canRead: false,
    canWrite: false,
  };
  try {
    const [account] = await session.read(ACCOUNT);
    answer.latencyMs = Math.ceil(performance.now() - started);
    answer.user = String(account.get("role"));
    return { ...answer, ...(await Privileges(session)) };
  } catch (err) {
    if (!(err instanceof DatabaseError)) {
      return Unanswered(err instanceof Error ? err : new Error(String(err)));
    }
    const latencyMs =
      answer.latencyMs || Math.ceil(performance.now() - started);
    return { ...answer, latencyMs, unreadable: "cannot-list" };
  }
}

async function SignIn(line: Line): Promise<ProbeAnswer> {
  try {
    await line.client.connect();
  } catch (err) {
    return Refusal(err instanceof Error ? err : new Error(String(err)));
  }
  return Inspect(line.client);
}

/** Settles with {@link Aborted} once `signal` aborts, and withdraws its listener when told to. */
function WhenAborted(signal: AbortSignal, onAbort: () => void) {
  let withdraw = Ignore;
  const answer = new Promise<ProbeAnswer>((resolve) => {
    const abort = () => {
      onAbort();
      resolve(Aborted());
    };
    signal.addEventListener("abort", abort, { once: true });
    withdraw = () => signal.removeEventListener("abort", abort);
  });
  return { answer, withdraw };
}

/**
 * Signs in to PostgreSQL with `pg` and answers what the account may do over the relations the
 * catalog's `ListRelations` sees, judged per relation as the catalog judges them, and whether it
 * may create a table in the database, which counts as write access. Every client it
 * opens is closed once it answers. When `signal` aborts before then, or has already aborted, it
 * shuts every socket at once, or opens none, and answers {@link Aborted} whatever the server
 * said. An abort during the close shuts every socket at once too.
 */
export const probe: Probe = async ({ url, timeoutMs, signal }) => {
  if (signal.aborted) {
    return Aborted();
  }
  let line: Line | undefined;
  const aborted = WhenAborted(signal, () => line && Shut(line));
  try {
    const reading = ReadUrl(url);
    if (reading.kind === "refused") {
      return { outcome: "refused", refusal: "other", message: reading.message };
    }
    line = Open(url, reading.url.password, timeoutMs);
    const sslRefusal = SslRefusal(line.client);
    if (sslRefusal) {
      return { outcome: "refused", refusal: "other", message: sslRefusal };
    }
    return await Promise.race([SignIn(line), aborted.answer]);
  } catch (err) {
    return Unanswered(err instanceof Error ? err : new Error(String(err)));
  } finally {
    aborted.withdraw();
    if (line) {
      Close(line, signal);
    }
  }
};
