import { GetDialect } from "../connection";

const LOCK_WAIT_SECONDS = 1;

/** Has convergence wait 1 s, not its own 5 s, for a table another transaction holds, in the suite that calls it. */
export function ShortenLockWaits(): void {
  let restore = () => {};

  before(() => {
    const { ddl } = GetDialect();
    const lockWait = ddl.lockWait.bind(ddl);
    ddl.lockWait = (seconds) => lockWait(seconds && LOCK_WAIT_SECONDS);
    restore = () => {
      ddl.lockWait = lockWait;
    };
  });

  after(() => {
    restore();
  });
}
