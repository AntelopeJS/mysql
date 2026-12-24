/** What a pool keeps: a connection of a client library that has no pool of its own. */
interface Pooled {
  /** Whether it still takes statements, as far as the client knows. */
  readonly isOpen: boolean;
  close(): void;
  /** Closes it while nothing runs on it, for a client whose server takes part in that. */
  end?(): Promise<void>;
}

/** The connections cursors and transactions hold, at most `limit` at once, the idle ones kept open. */
export class Connections<Handle extends Pooled> {
  readonly #idle: Handle[] = [];
  readonly #waiting: ((handle: Handle | Promise<Handle>) => void)[] = [];
  #open = 0;
  #isClosed = false;

  public constructor(
    private readonly make: () => Promise<Handle>,
    private readonly limit: number,
  ) {}

  public take(): Promise<Handle> {
    for (let idle = this.#idle.pop(); idle; idle = this.#idle.pop()) {
      if (idle.isOpen) {
        return Promise.resolve(idle);
      }
      this.#open -= 1;
    }
    if (this.#open < this.limit) {
      this.#open += 1;
      return this.#made();
    }
    const { promise, resolve } = Promise.withResolvers<Handle>();
    this.#waiting.push(resolve);
    return promise;
  }

  public give(handle: Handle, isUsable: boolean): void {
    if (isUsable && handle.isOpen && !this.#isClosed) {
      this.#passOn(handle);
      return;
    }
    handle.close();
    this.#passOn();
  }

  /** Closes the idle connections, and each held one as it is given back. */
  public async close(): Promise<void> {
    this.#isClosed = true;
    await Promise.all(
      this.#idle.splice(0).map(async (handle) => {
        if (handle.end) {
          await handle.end();
        } else {
          handle.close();
        }
      }),
    );
  }

  /** Opens a connection, and gives its place to the next where it cannot be opened. */
  async #made(): Promise<Handle> {
    try {
      return await this.make();
    } catch (error) {
      this.#passOn();
      throw error;
    }
  }

  /** Hands a place, and the connection in it if there is one, to who waits longest, or keeps it. */
  #passOn(handle?: Handle): void {
    const next = this.#waiting.shift();
    if (next) {
      next(handle ?? this.#made());
    } else if (handle) {
      this.#idle.push(handle);
    } else {
      this.#open -= 1;
    }
  }
}
