import { Connection, type ConnectionConfiguration } from "tedious";

import { Logger } from "../../../logger";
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

/** One signed-in connection of `tedious`, and whether it still is one. */
export class Client {
  #isOpen = true;
  #id = 0;

  private constructor(public readonly native: Connection) {}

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
   * event with no listener ends the process; what ends it meanwhile fails its next statement. Once
   * `signal` aborts, the connection closes, whether it has signed in or not.
   */
  public static async Open(
    config: ConnectionConfiguration,
    signal?: AbortSignal,
  ): Promise<Client> {
    const native = new Connection({
      ...config,
      options: { appName: APP_NAME, ...config.options, ...MODULE_OPTIONS },
    });
    const client = new Client(native);
    native.on("error", (error: Error) => {
      Logger.Warn("a pooled SQL Server connection failed", error);
    });
    const close = () => client.close();
    signal?.addEventListener("abort", close, { once: true });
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
}
