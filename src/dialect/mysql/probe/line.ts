import net from "node:net";
import {
  type Connection as DriverConnection,
  type RowDataPacket,
  createConnection,
} from "mysql2";
import type {
  ProbeAnswer,
  ProbeRefusal,
} from "@antelopejs/interface-database-catalog";

import { ParseRow, type Row } from "../../../driver";
import type { Session } from "../../../session";
import { IsString } from "../../../implementations/database/guards";
import {
  Confirmed,
  Creates,
  Deletes,
  ReadRelationAccess,
} from "../../../implementations/database/external-catalog";
import { Bind, int, type Sql, sql } from "../../../statement";
import { DIALECTS, DetectDialect } from "../..";
import type { RelationAccess } from "../../external";
import { PreparesOn, ReadRows } from "../driver/connection";
import { MODULE_POOL_OPTIONS } from "../options";
import { SPELLING } from "../spelling";

const ACCESS_DENIED = "ER_ACCESS_DENIED_ERROR";

/** The refusal of each server error a person can act on, by the code `mysql2` gives it; any other `ER_*` is `other`. */
const REFUSALS: ReadonlyMap<string, ProbeRefusal> = new Map([
  [ACCESS_DENIED, "credentials"],
  ["ER_HOST_NOT_PRIVILEGED", "host"],
  ["ER_BAD_DB_ERROR", "database"],
  ["ER_DBACCESS_DENIED_ERROR", "database-denied"],
]);

const SERVER_ERROR = "ER_";

/**
 * The codes of a sign-in the server answered in a way the probe cannot complete: the password in
 * clear, an authentication step `mysql2` cannot take, TLS the server does not offer, packets out
 * of the protocol, a TLS handshake the server failed, or a certificate that fails.
 */
const SERVER_ANSWERED: ReadonlySet<string> = new Set([
  "MYSQL_CLEAR_PASSWORD_NOT_ENABLED",
  "AUTH_SWITCH_PLUGIN_ERROR",
  "HANDSHAKE_NO_SSL_SUPPORT",
  "PROTOCOL_PACKETS_OUT_OF_ORDER",
  "PROTOCOL_INCORRECT_PACKET_SEQUENCE",
  "PROTOCOL_UNEXPECTED_PACKET",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_UNTRUSTED",
  "CERT_REJECTED",
  "HOSTNAME_MISMATCH",
]);

/** The code prefix of an alert or a protocol error the server's side of a TLS handshake raised. */
const TLS_HANDSHAKE = "ERR_SSL_";

/** The code `mysql2` gives a sign-in that needs the server's RSA public key over a connection without TLS. */
const PUBLIC_KEY_REFUSED = "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED";

/** What the probe answers in place of {@link PUBLIC_KEY_REFUSED}: the URL options that let the sign-in through. */
const PUBLIC_KEY_NEEDED =
  "The server encrypts the password with its RSA public key, and fetching that key over a connection without TLS lets anyone on the network path swap it and read the password. Add one of these to the URL's query: ssl to connect over TLS, serverPublicKey with the server's public key in PEM, or allowPublicKeyRetrieval=true to fetch the key anyway.";

/** What `mysql2` says, with no code, when the server asks for an authentication plugin it lacks. */
const UNKNOWN_PLUGIN = "Server requests authentication using unknown plugin";

/**
 * Whether a failure comes from how the server answered, as opposed to the network, a timeout or
 * this host: a full file table, memory, a module that failed to load.
 */
function IsServerAnswer(message: string, code: string | undefined): boolean {
  if (code === undefined) {
    return message.startsWith(UNKNOWN_PLUGIN);
  }
  return SERVER_ANSWERED.has(code) || code.startsWith(TLS_HANDSHAKE);
}

/**
 * How far the sign-in went: no word from a server yet, a server's greeting, or the account signed
 * in. A sign-in that fails after the greeting because of how the server answered is refused.
 */
export type Stage = "connecting" | "greeted" | "signed-in";

/** What the probe's worker is given: the URL it connects to, its options sorted, and its timeout. */
export interface WorkerTask {
  uri: string;
  timeoutMs: number;
}

/** What the probe's worker posts: how far the sign-in went, then its answer. */
export type WorkerMessage = { stage: Stage } | { answer: ProbeAnswer };

const ACCOUNT = sql`SELECT CURRENT_USER() AS account, DATABASE() AS current_database, VERSION() AS version`;

/**
 * What a socket path answers that nothing answered at: the same whether the path is missing, is no
 * socket or refuses, so the answer tells nothing about the files of the probing host.
 */
const NO_SOCKET = "Nothing answered at the socket path.";

/** The message of a failure that says nothing and carries no code. */
const UNSAID = "the connection failed without a message";

const MS_PER_SECOND = 1000;

/**
 * Bounds how long a statement of the probe waits for a lock, a metadata lock among them: one
 * second past the probe's own timeout, so the probe answers first, and the server ends the wait
 * soon after the probe has gone. MySQL notices a closed client only once the wait ends.
 */
function LockWait(timeoutMs: number): Sql {
  return sql`SET SESSION lock_wait_timeout = ${int(Math.ceil(timeoutMs / MS_PER_SECOND) + 1)}`;
}

/** The code `mysql2` gives an error: `ER_*` for one the server answered, a Node code for one of the network. */
function CodeOf(error: Error): string | undefined {
  if (!("code" in error)) {
    return undefined;
  }
  return IsString(error.code) ? error.code : undefined;
}

/**
 * What a failure says, never empty. Node fails a host name with several addresses, such as
 * `localhost`, with an `AggregateError` whose own message is empty, so its errors speak for it.
 */
function MessageOf(error: Error): string {
  const message =
    error instanceof AggregateError && error.message === ""
      ? error.errors
          .map((each) =>
            MessageOf(each instanceof Error ? each : new Error(String(each))),
          )
          .join("; ")
      : error.message;
  return message === "" ? (CodeOf(error) ?? UNSAID) : message;
}

function Text(row: Row | undefined, column: string): string | undefined {
  const cell = row?.get(column);
  if (cell === null || cell === undefined) {
    return undefined;
  }
  return Buffer.isBuffer(cell) ? cell.toString("utf8") : String(cell);
}

/** What `mysql2` passes its stream factory: where to connect, as it read the URL. */
interface StreamRequest {
  config: {
    host: string;
    port: number;
    socketPath?: string;
    localAddress?: string;
    enableKeepAlive: boolean;
    keepAliveInitialDelay: number;
  };
}

type SignedIn = Extract<ProbeAnswer, { outcome: "signed-in" }>;

/**
 * The one connection a probe opens, and every socket `mysql2` connected it through. `mysql2`'s
 * `destroy` only ends the socket's writing side, and its `end` settles before the server has
 * closed its own, so the line keeps the sockets to shut them.
 */
class Line {
  readonly connection: DriverConnection;
  private readonly sockets: net.Socket[] = [];
  private shut = false;
  stage: Stage = "connecting";

  constructor(
    uri: string,
    readonly timeoutMs: number,
    private readonly onStage: (stage: Stage) => void,
  ) {
    const options = {
      ...MODULE_POOL_OPTIONS,
      flags: [...MODULE_POOL_OPTIONS.flags],
      connectTimeout: timeoutMs,
      enableCleartextPlugin: false,
      stream: ({ config }: StreamRequest) => {
        const socket = config.socketPath
          ? net.connect(config.socketPath)
          : net.connect({
              port: config.port,
              host: config.host,
              localAddress: config.localAddress,
            });
        socket.setNoDelay(true);
        if (config.enableKeepAlive) {
          socket.setKeepAlive(true, config.keepAliveInitialDelay);
        }
        socket.once("data", () => {
          if (this.stage === "connecting") {
            this.reach("greeted");
          }
        });
        this.sockets.push(socket);
        return socket;
      },
    };
    this.connection = createConnection({ ...options, uri });
    this.connection.on("error", () => undefined);
  }

  /** Moves the sign-in on to `stage`, and says so. */
  reach(stage: Stage): void {
    this.stage = stage;
    this.onStage(stage);
  }

  /** `work`, unless the server takes longer than the timeout to answer. */
  answer<T>(work: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`timed out: no answer within ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      work.then(resolve, reject).finally(() => clearTimeout(timer));
    });
  }

  /** The line as the catalog reads relations on, each statement bounded as {@link answer} bounds it. */
  session(dialect: Session["dialect"]): Session {
    const client = this.connection.promise();
    return {
      dialect,
      read: (statement) => this.answer(ReadRows(client, statement)),
      prepares: (statement) =>
        this.answer(PreparesOn(client, dialect, statement)),
    };
  }

  /** Shuts every socket at once. */
  readonly destroy = (): void => {
    if (this.shut) {
      return;
    }
    this.shut = true;
    for (const socket of this.sockets) {
      socket.destroy();
    }
  };

  /**
   * Says goodbye, and shuts the sockets once it has gone out, or after the timeout when it has not.
   * `mysql2` settles its `end` before it writes the goodbye, so the sockets end on the next turn.
   */
  close(): void {
    const timer = setTimeout(this.destroy, this.timeoutMs);
    timer.unref();
    this.connection.end(() => {
      setImmediate(() => {
        for (const socket of this.sockets) {
          socket.end(this.destroy);
        }
      });
    });
  }
}

/** Whether the account may insert, update or delete in any of the relations, as the catalog decides each. */
async function AnyWrite(
  session: Session,
  rows: readonly RelationAccess[],
): Promise<boolean> {
  for (const row of rows.filter((listed) => listed.insert || listed.update)) {
    const confirmed = await Confirmed(session, row);
    if (confirmed.insert || confirmed.update) {
      return true;
    }
  }
  for (const row of rows) {
    if (await Deletes(session, row)) {
      return true;
    }
  }
  return false;
}

/** Whether the account may read any of the relations, as the catalog confirms each, or sees none. */
async function AnyRead(
  session: Session,
  rows: readonly RelationAccess[],
): Promise<boolean> {
  if (rows.length === 0) {
    return true;
  }
  for (const row of rows.filter((listed) => listed.readable)) {
    if ((await Confirmed(session, row)).readable) {
      return true;
    }
  }
  return false;
}

/**
 * Signs in, reads the account, and decides what it may do with the relations of the URL's
 * database. It may write when it may create a table there, so an empty database it may build in
 * is not read-only.
 */
async function Inspect(line: Line): Promise<ProbeAnswer> {
  const client = line.connection.promise();
  await line.answer(client.connect());
  line.reach("signed-in");
  const started = performance.now();
  const [cells] = await line.answer(
    client.query<RowDataPacket[]>(Bind(ACCOUNT, SPELLING).sql),
  );
  const account = cells[0] && ParseRow(Object.entries(cells[0]));
  const signedIn: Pick<SignedIn, "outcome" | "latencyMs" | "user"> = {
    outcome: "signed-in",
    latencyMs: Math.ceil(performance.now() - started),
    user: Text(account, "account"),
  };
  const database = Text(account, "current_database");
  if (database === undefined) {
    return {
      ...signedIn,
      canRead: false,
      canWrite: false,
      unreadable: "no-database-named",
    };
  }
  const dialect = DIALECTS[DetectDialect(Text(account, "version") ?? "")];
  try {
    await line.answer(
      client.query(Bind(dialect.session.pin({}), SPELLING).sql),
    );
    await line.answer(
      client.query(Bind(LockWait(line.timeoutMs), SPELLING).sql),
    );
    const session = line.session(dialect);
    const rows = await ReadRelationAccess(session, [database]);
    return {
      ...signedIn,
      canRead: await AnyRead(session, rows),
      canWrite:
        (await Creates(session, database)) || (await AnyWrite(session, rows)),
    };
  } catch (error) {
    if (!(error instanceof Error) || !CodeOf(error)?.startsWith(SERVER_ERROR)) {
      throw error;
    }
    return {
      ...signedIn,
      canRead: false,
      canWrite: false,
      unreadable: "cannot-list",
    };
  }
}

/**
 * Why the server refused the sign-in. A refused account the URL gives no password for is
 * `sign-in-required`, as the server wants a password the URL does not give.
 */
function RefusalOf(code: string, passwordGiven: boolean): ProbeRefusal {
  if (code === ACCESS_DENIED && !passwordGiven) {
    return "sign-in-required";
  }
  return REFUSALS.get(code) ?? "other";
}

/** A failure, given how far the sign-in went: a refusal the server answered, one it made by how it answered, else no answer at all. */
export function Failed(
  error: Error,
  passwordGiven: boolean,
  stage: Stage,
  throughSocket = false,
): ProbeAnswer {
  const code = CodeOf(error);
  if (code === PUBLIC_KEY_REFUSED) {
    return { outcome: "refused", refusal: "other", message: PUBLIC_KEY_NEEDED };
  }
  const message = MessageOf(error);
  if (code?.startsWith(SERVER_ERROR)) {
    return {
      outcome: "refused",
      refusal: RefusalOf(code, passwordGiven),
      message,
    };
  }
  if (stage === "greeted" && IsServerAnswer(message, code)) {
    return { outcome: "refused", refusal: "other", message };
  }
  return {
    outcome: "unreachable",
    message: throughSocket && stage === "connecting" ? NO_SOCKET : message,
  };
}

/**
 * Signs in to the MySQL or MariaDB server at `uri`, a URL the probe has sorted the options of, and
 * answers what the account may do with the relations of its database, deciding each relation as
 * the catalog does. It says how far the sign-in went through `onStage`, runs no statement that
 * writes, and never rejects. It closes its connection once it has answered, and on an answer of
 * no server shuts the socket at once.
 */
export async function RunProbe(
  uri: string,
  timeoutMs: number,
  onStage: (stage: Stage) => void,
): Promise<ProbeAnswer> {
  let line: Line;
  try {
    line = new Line(uri, timeoutMs, onStage);
  } catch (error) {
    return Failed(
      error instanceof Error ? error : new Error(String(error)),
      true,
      "connecting",
    );
  }
  let answer: ProbeAnswer;
  try {
    answer = await Inspect(line);
  } catch (error) {
    answer = Failed(
      error instanceof Error ? error : new Error(String(error)),
      Boolean(line.connection.config.password),
      line.stage,
      Boolean(line.connection.config.socketPath),
    );
  }
  if (answer.outcome === "unreachable") {
    line.destroy();
  } else {
    line.close();
  }
  return answer;
}
