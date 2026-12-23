import { accessSync, constants, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import type {
  Probe,
  ProbeAnswer,
} from "@antelopejs/interface-database-catalog";

import { Aborted } from "../../probe";
import { DescribeConnectFailure, IsNoDatabase } from "../connect-failure";
import { Unblocked } from "../driver/connection";
import { LocationOf } from "../options";

function IsWritable(file: string): boolean {
  try {
    accessSync(file, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** A file the probe cannot open, as the database the URL names not being there or not being one. */
function Refusal(error: Error, url: string): ProbeAnswer {
  return {
    outcome: "refused",
    refusal: IsNoDatabase(error) ? "database" : "other",
    message: DescribeConnectFailure(error, url),
  };
}

/** Opens a file to read it, and reads its catalog, which is what says that it is a database. */
function Inspect(file: string): ProbeAnswer {
  statSync(file);
  const started = performance.now();
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    database.prepare("SELECT count(*) FROM sqlite_schema").get();
  } finally {
    database.close();
  }
  return {
    outcome: "signed-in",
    latencyMs: Math.ceil(performance.now() - started),
    canRead: true,
    canWrite: IsWritable(file),
  };
}

/**
 * Says whether a file is a SQLite database this process can read and write. It never makes the file:
 * a path with nothing at it is refused, though the module would create a database there. A file
 * another program is writing is asked again until `timeoutMs` has passed.
 */
export const probe: Probe = async ({ url, timeoutMs, signal }) => {
  try {
    const location = LocationOf(url);
    return await Unblocked(() => {
      if (signal.aborted) {
        return Aborted();
      }
      return location.kind === "memory"
        ? { outcome: "signed-in", latencyMs: 0, canRead: true, canWrite: true }
        : Inspect(location.file);
    }, timeoutMs);
  } catch (error) {
    return Refusal(
      error instanceof Error ? error : new Error(String(error)),
      url,
    );
  }
};
