import { Connection, type ConnectionConfiguration } from "tedious";

import { Closed } from "../../sockets";
import { Run } from "./requests";

/**
 * What the module sets of every connection. The decoding reads columns by place, the messages of the
 * server are read in English, and a computed column takes no index unless `ARITHABORT` is on. A
 * statement's own time limit is set as it runs.
 */
const MODULE_OPTIONS = {
  useColumnNames: false,
  camelCaseColumns: false,
  rowCollectionOnDone: false,
  rowCollectionOnRequestCompletion: false,
  language: "us_english",
  dateFormat: "ymd",
  enableArithAbort: true,
  useUTC: true,
  requestTimeout: 0,
} as const;

const APP_NAME = "@antelopejs/sql";

/** The least class of an error the server ends the session with. */
const ENDS_SESSION = 20;

const SESSION_ID = { sql: "SELECT @@SPID AS id", args: [] };

/**
 * Signs in. `tedious` fails a refused sign-in with the last thing the server said, which is the same
 * for a wrong password and for a database it does not have, so all it said is the error's cause.
 */
function SignIn(native: Connection): Promise<void> {
  const said: Error[] = [];
  const hear = (one: { message: string; number: number }) => {
    said.push(Object.assign(new Error(one.message), { number: one.number }));
  };
  native.on("errorMessage", hear);
  return new Promise((resolve, reject) => {
    native.connect((error) => {
      native.off("errorMessage", hear);
      if (!error) {
        resolve();
        return;
      }
      error.cause ??= new AggregateError(said);
      reject(error);
    });
  });
}

/** What ends a connection from outside, and who hears that one ended by itself. */
interface Watched {
  readonly signal?: AbortSignal;
  readonly failed?: (error: Error) => void;
}

/** One signed-in connection of `tedious`, and whether it still is one. */
export class Client {
  #isOpen = true;
  #isEnding = false;
  #id = 0;

  private constructor(
    public readonly native: Connection,
    private readonly failed: (error: Error) => void = () => undefined,
  ) {}

  /** The server's id of the session. */
  public get id(): number {
    return this.#id;
  }

  /** Whether the server or the network has not ended the connection, as far as the client knows. */
  public get isOpen(): boolean {
    return this.#isOpen;
  }

  /**
   * Signs in. The connection keeps an `error` listener for as long as it lives, since an `error`
   * event with no listener ends the process; what ends it meanwhile fails its next statement. A
   * session the server ends fails its statement a moment before the socket closes, and is not open
   * from then on. Once `signal` aborts, the connection closes, whether it has signed in or not.
   */
  public static async Open(
    config: ConnectionConfiguration,
    { signal, failed }: Watched = {},
  ): Promise<Client> {
    const native = new Connection({
      ...config,
      options: { appName: APP_NAME, ...config.options, ...MODULE_OPTIONS },
    });
    const client = new Client(native, failed);
    native.on("error", (error: Error) => {
      if (!client.#isEnding) {
        client.failed(error);
      }
    });
    const close = () => client.close();
    signal?.addEventListener("abort", close, { once: true });
    native.on("errorMessage", (error: { class: number }) => {
      client.#isOpen &&= error.class < ENDS_SESSION;
    });
    native.on("end", () => {
      client.#isOpen = false;
      signal?.removeEventListener("abort", close);
    });
    try {
      await SignIn(native);
      const { rows } = await Run(native, SESSION_ID, { timeoutMs: 0 });
      client.#id = Number(rows[0]?.get("id"));
      return client;
    } catch (error) {
      close();
      throw error;
    }
  }

  public close(): void {
    this.#isOpen = false;
    this.native.close();
  }

  /**
   * Closes the connection while no request runs on it, and settles once the server has closed its
   * side. After {@link close}, the server may keep the connection for a while longer. `tedious`
   * takes the server's side closing for a failure, which this one is not.
   */
  public async end(): Promise<void> {
    this.#isOpen = false;
    this.#isEnding = true;
    const { socket } = this.native;
    if (socket) {
      socket.end();
      await Closed([socket], this.failed);
    }
  }
}
