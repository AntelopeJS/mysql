import type { Pool, PoolClient } from "pg";

/** Takes the client the pool gives, which it then releases, or why the pool gives none. */
type Taker = (refused: Error | undefined, client?: PoolClient) => void;

/**
 * The clients of a pool. `pg-pool` never answers a request that is still in its queue when the pool
 * ends, whether the pool was full or was about to give an idle client, so this refuses it.
 */
export class Clients {
  /** The requests the pool put in its queue, oldest first, until it answers them. */
  readonly #queued = new Set<Taker>();

  public constructor(private readonly pool: Pool) {}

  /** Whether more clients are idle than callers wait. */
  public get hasIdle(): boolean {
    return this.pool.idleCount > this.pool.waitingCount;
  }

  public next(taker: Taker): void {
    const { waitingCount } = this.pool;
    this.pool.connect((refused, client) => {
      this.#queued.delete(taker);
      taker(refused, client);
    });
    if (this.pool.waitingCount > waitingCount) {
      this.#queued.add(taker);
    }
  }

  public take(): Promise<PoolClient> {
    return new Promise((resolve, reject) => {
      this.next((refused, client) => {
        if (client) {
          resolve(client);
        } else {
          reject(refused);
        }
      });
    });
  }

  /**
   * Refuses the requests still in the queue and ends the pool, which waits for the clients held and
   * for those it is opening. The queue gives its oldest request a client first, so what is left of it
   * is the newest ones.
   */
  public end(): Promise<void> {
    const left = this.#queued.size - this.pool.waitingCount;
    for (const taker of [...this.#queued].slice(left)) {
      taker(
        new Error(
          "the PostgreSQL pool ended before it had a connection to give, so nothing ran",
        ),
      );
    }
    this.#queued.clear();
    return this.pool.end();
  }
}
