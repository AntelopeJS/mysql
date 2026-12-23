/** Gives the turn back; called once. */
export type Turn = () => void;

/**
 * The one turn at writing a process has. SQLite lets one connection write at a time and answers the
 * others that it is busy, so the writers of one process wait here, in the order they came.
 */
export class WriteQueue {
  #last: Promise<void> = Promise.resolve();
  #holders = 0;

  /** Whether a writer holds the turn or waits for it. */
  public get isTaken(): boolean {
    return this.#holders > 0;
  }

  public async take(): Promise<Turn> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const before = this.#last;
    this.#last = promise;
    this.#holders += 1;
    await before;
    return () => {
      this.#holders -= 1;
      resolve();
    };
  }
}
