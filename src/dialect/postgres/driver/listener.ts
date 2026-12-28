import { Client, type ClientConfig } from "pg";

import type { Heard } from "../../../driver";
import { Logger } from "../../../logger";
import { Bind, ident, sql } from "../../../statement";
import { SPELLING } from "../spelling";

const FIRST_BACKOFF_MS = 50;
const LARGEST_BACKOFF_MS = 5000;
const BACKOFF_FACTOR = 2;

const LISTENER_FAILED =
  "the PostgreSQL change listener's connection failed and is being re-established";

/**
 * The connection that listens on one channel, opened again whenever it fails.
 *
 * It is no pooled client: it is held as long as a feed may open, and a pool waits for every client it
 * lent before it ends. A failure only makes feeds later, since each still reads its log on a timer.
 *
 * It says goodbye and never waits for the server to close its side, which a server may leave undone:
 * whoever owns the sockets of `config.stream` waits for them, and cuts the ones left open.
 */
class Listener {
  #client?: Client;
  #retry?: NodeJS.Timeout;
  #backoffMs = FIRST_BACKOFF_MS;
  #isStopped = false;

  public constructor(
    private readonly config: ClientConfig,
    private readonly channel: string,
    private readonly heard: Heard,
  ) {}

  /** Settles once the server listens, or once the first attempt failed and another is due. */
  public async start(): Promise<void> {
    try {
      await this.#establish();
    } catch (err) {
      Logger.Warn(LISTENER_FAILED, err);
      this.#reconnectLater();
    }
  }

  public stop(): void {
    this.#isStopped = true;
    clearTimeout(this.#retry);
    const open = this.#client;
    this.#client = undefined;
    void open?.end();
  }

  async #establish(): Promise<void> {
    const client = new Client(this.config);
    client.on("error", (err) => {
      if (this.#client === client) {
        this.#client = undefined;
        Logger.Warn(LISTENER_FAILED, err);
        this.#reconnectLater();
      }
    });
    client.on("notification", ({ payload }) => {
      this.heard(payload);
    });
    try {
      await client.connect();
      await client.query(
        Bind(sql`LISTEN ${ident(this.channel)}`, SPELLING).sql,
      );
    } catch (err) {
      void client.end();
      throw err;
    }
    if (this.#isStopped) {
      void client.end();
      return;
    }
    this.#client = client;
    this.#backoffMs = FIRST_BACKOFF_MS;
  }

  /** What was announced while the connection was down is gone, so every table may have changed. */
  async #reconnect(): Promise<void> {
    try {
      await this.#establish();
      this.heard();
    } catch {
      this.#backoffMs = Math.min(
        this.#backoffMs * BACKOFF_FACTOR,
        LARGEST_BACKOFF_MS,
      );
      this.#reconnectLater();
    }
  }

  #reconnectLater(): void {
    if (this.#isStopped) {
      return;
    }
    this.#retry = setTimeout(() => {
      void this.#reconnect();
    }, this.#backoffMs);
    this.#retry.unref();
  }
}

/** Listens on `channel` over a connection of its own, and answers the function that stops it. */
export async function ListenOn(
  config: ClientConfig,
  channel: string,
  heard: Heard,
): Promise<() => Promise<void>> {
  const listener = new Listener(config, channel, heard);
  await listener.start();
  return async () => listener.stop();
}
