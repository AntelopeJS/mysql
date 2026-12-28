import type { Driver } from "./driver";
import { Logger } from "./logger";

/** How long a statement waits for one of the allowed pools before it is refused. */
const LONGEST_WAIT_MS = 30_000;

/** A pool a statement may use until it gives it back, which it does once however often it says so. */
export interface Lease {
  readonly driver: Driver;
  release(): void;
}

/** What bounds the pools of a server's databases. */
export interface PoolBounds {
  readonly maxOpenPools: number;
  readonly poolIdleMs: number;
  /** How long a statement waits for a pool; a spec shortens it. */
  readonly longestWaitMs?: number;
}

/** One pool, from the moment its first connection is asked for until its last one is closed. */
interface Slot {
  readonly database: string;
  readonly driver: Promise<Driver>;
  users: number;
  usedAt: number;
  idle?: NodeJS.Timeout;
  /** Settles once its connections are closed; absent until it starts to close. */
  closing?: Promise<void>;
}

/**
 * The pools of the databases a project's instances name: one for each database, opened on its first
 * use, and never more than `maxOpenPools`, a pool on its way in or out included.
 *
 * A pool in use is never closed. A database with no pool takes the place of the one idle longest,
 * once that one has closed its connections, and waits while every pool is in use. A pool nobody
 * used for `poolIdleMs` closes.
 */
export class InstancePools {
  readonly #slots = new Map<string, Slot>();
  #waiting: (() => void)[] = [];
  #isEnded = false;

  public constructor(
    private readonly bounds: PoolBounds,
    private readonly open: (database: string) => Promise<Driver>,
  ) {}

  /** The pool of a database, held open until the lease is released. */
  public async lease(database: string): Promise<Lease> {
    const deadline =
      Date.now() + (this.bounds.longestWaitMs ?? LONGEST_WAIT_MS);
    let slot = this.#take(database);
    while (!slot) {
      await this.#change(deadline);
      slot = this.#take(database);
    }
    return this.#leased(slot);
  }

  /** Closes every pool, and refuses whoever still waits for one. */
  public async end(): Promise<void> {
    this.#isEnded = true;
    this.#wake();
    await Promise.all(
      [...this.#slots.values()].map((slot) => this.#close(slot)),
    );
  }

  /** Counts the caller among the users of a database's pool, or answers nothing while there is no place for one. */
  #take(database: string): Slot | undefined {
    if (this.#isEnded) {
      throw new Error("the instance pools are closed: the module disconnected");
    }
    const slot = this.#slots.get(database) ?? this.#opened(database);
    if (!slot || slot.closing) {
      return undefined;
    }
    clearTimeout(slot.idle);
    slot.users += 1;
    return slot;
  }

  #opened(database: string): Slot | undefined {
    if (this.#slots.size >= this.bounds.maxOpenPools) {
      this.#makeRoom();
      return undefined;
    }
    const slot: Slot = {
      database,
      driver: this.open(database),
      users: 0,
      usedAt: Date.now(),
    };
    this.#slots.set(database, slot);
    return slot;
  }

  /** Closes the pool idle longest, unless those already closing are enough for everyone who waits. */
  #makeRoom(): void {
    const slots = [...this.#slots.values()];
    if (slots.filter((slot) => slot.closing).length > this.#waiting.length) {
      return;
    }
    const [oldest] = slots
      .filter((slot) => slot.users === 0 && !slot.closing)
      .sort((left, right) => left.usedAt - right.usedAt);
    if (oldest) {
      void this.#close(oldest);
    }
  }

  async #leased(slot: Slot): Promise<Lease> {
    let isReleased = false;
    const release = () => {
      if (!isReleased) {
        isReleased = true;
        this.#release(slot);
      }
    };
    try {
      return { driver: await slot.driver, release };
    } catch (err) {
      this.#forget(slot);
      throw err;
    }
  }

  #release(slot: Slot): void {
    slot.users -= 1;
    slot.usedAt = Date.now();
    if (slot.users > 0 || slot.closing) {
      return;
    }
    slot.idle = setTimeout(
      () => void this.#close(slot),
      this.bounds.poolIdleMs,
    );
    slot.idle.unref();
    this.#wake();
  }

  /** Closes a pool once, whoever asks and however often. */
  #close(slot: Slot): Promise<void> {
    slot.closing ??= this.#ended(slot);
    return slot.closing;
  }

  async #ended(slot: Slot): Promise<void> {
    clearTimeout(slot.idle);
    try {
      await (await slot.driver).end();
    } catch (err) {
      Logger.Warn(
        `closing the pool of database '${slot.database}' failed`,
        err,
      );
    } finally {
      this.#forget(slot);
    }
  }

  #forget(slot: Slot): void {
    if (this.#slots.get(slot.database) === slot) {
      this.#slots.delete(slot.database);
    }
    this.#wake();
  }

  /** Lets everyone who waits look again, in the order they came. */
  #wake(): void {
    const waiting = this.#waiting;
    this.#waiting = [];
    for (const look of waiting) {
      look();
    }
  }

  /** Settles once a pool became idle or closed, or fails at the deadline. */
  #change(deadline: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const look = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(
        () => {
          this.#waiting = this.#waiting.filter((one) => one !== look);
          reject(this.#exhausted());
        },
        Math.max(deadline - Date.now(), 0),
      );
      this.#waiting.push(look);
    });
  }

  #exhausted(): Error {
    const { maxOpenPools, longestWaitMs = LONGEST_WAIT_MS } = this.bounds;
    return new Error(
      `no instance pool became free in ${longestWaitMs} ms: the ${maxOpenPools} that instanceDatabases.maxOpenPools allows are all in use, and a cursor uses its pool for as long as it is iterated. Raise instanceDatabases.maxOpenPools, and lower the size of each pool if the server runs out of connections`,
    );
  }
}
