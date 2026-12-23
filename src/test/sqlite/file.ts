import { DatabaseSync } from "node:sqlite";

import { GetOptions } from "../../config";
import { LocationOf } from "../../dialect/sqlite/options";

/** Whether the suite runs in memory, where no other connection reaches the database. */
export function IsInMemory(): boolean {
  return LocationOf(GetOptions().url).kind === "memory";
}

/** A connection of another program to the file under test, which knows nothing of the module. */
export function OpenedByAnother(): DatabaseSync {
  const location = LocationOf(GetOptions().url);
  if (location.kind === "memory") {
    throw new Error("No other program reaches a database in memory");
  }
  return new DatabaseSync(location.file);
}
