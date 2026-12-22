import type { CaptureSyntax } from "../capture";
import type { Sql } from "../../statement";
import { Unported } from "./unported";

function Refuse(): never {
  return Unported("change feeds");
}

/** Keeps no change log, so a feed is refused as it opens and every other query runs. */
export const CAPTURE: CaptureSyntax = {
  bootstrap: () => [],
  birth: Refuse,
  triggers: Refuse,
  createTrigger: Refuse,
  dropTrigger: Refuse,
  triggerRefusal: () => undefined,
  tooDeep: () => false,
  cutAggregate: () => false,
  lockTable: Refuse,
  get unlockTables(): Sql {
    return Refuse();
  },
  get markMoves(): Sql {
    return Refuse();
  },
  get unmarkMoves(): Sql {
    return Refuse();
  },
  loggedType: Refuse,
  unbox: Refuse,
  lockClock: Refuse,
  unsequenced: Refuse,
  stamp: Refuse,
  advance: Refuse,
  frontier: Refuse,
  changedTables: Refuse,
  poll: Refuse,
  reapThrough: Refuse,
  raiseReaped: Refuse,
  reap: Refuse,
};
