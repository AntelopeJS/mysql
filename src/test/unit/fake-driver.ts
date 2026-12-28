import { DIALECTS } from "../../dialect";
import type { Driver, HeldConnection } from "../../driver";

/** A connection that answers reads alone, and refuses whatever else a spec did not expect. */
export function ReadingConnection(
  read: HeldConnection["read"],
): HeldConnection {
  const unexpected = () =>
    Promise.reject(new Error("the spec expects reads alone"));
  return {
    id: 1,
    read,
    write: unexpected,
    apply: unexpected,
    prepares: unexpected,
    begin: unexpected,
    commit: unexpected,
    rollback: unexpected,
    stream: unexpected,
    release: () => undefined,
    destroy: () => undefined,
  };
}

/** A MySQL pool that takes its connections from `acquire`. */
export function FakeDriver(acquire: Driver["acquire"]): Driver {
  return {
    dialect: DIALECTS.mysql,
    poolAdvice: "",
    acquire,
    end: () => Promise.resolve(),
  };
}
