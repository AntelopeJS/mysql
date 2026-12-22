import type { AnnouncedCapture } from "../capture";
import type { Sql } from "../../statement";
import { REGISTRY_NAMESPACE } from "./names";
import { Unported } from "./unported";

function Refuse(): never {
  return Unported("change feeds");
}

/** Keeps no change log, so a feed is refused as it opens and every other query runs. */
export const CAPTURE: AnnouncedCapture = {
  log: { namespace: REGISTRY_NAMESPACE, table: "changes" },
  bootstrap: () => [],
  get birth(): Sql {
    return Refuse();
  },
  get opening(): Sql {
    return Refuse();
  },
  position: Refuse,
  triggers: { kind: "wholeRow", install: Refuse },
  tooDeep: () => false,
  cutAggregate: () => false,
  unbox: Refuse,
  channel: "antelopejs_changes",
  get reaper() {
    return Refuse();
  },
};
