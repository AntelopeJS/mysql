import type { SchemaDefinition } from "@antelopejs/interface-database/schema";

import { Logger } from "../logger";
import { Connect, Disconnect } from "../connection";
import type { Options } from "../config";
import { EnsureTriggers } from "../implementations/database/change-log";
import {
  GetTablePlan,
  Schemas,
  WaitForIndexes,
} from "../implementations/database/schema";

/** What a child process connects to, and the one schema it defines there. */
export interface ConvergingJob {
  readonly options: Options;
  readonly schemaId: string;
  readonly definition: SchemaDefinition;
}

/** What a child process reports: it can take a job, it found a lock held by another process, or how it ended. */
export type ConvergingReport =
  | { readonly kind: "ready" | "waiting" | "converged" }
  | { readonly kind: "failed"; readonly reason: string };

function Report(report: ConvergingReport): Promise<void> {
  return new Promise((resolve) => {
    process.send?.(report, () => resolve());
  });
}

/** Converges a schema on a connection pool of its own, triggers included, and gives the pool back. */
async function Converge(job: ConvergingJob): Promise<void> {
  await Connect(job.options);
  await Schemas.register(job.schemaId, job.definition);
  for (const tableId of Object.keys(job.definition)) {
    await EnsureTriggers(GetTablePlan(job.schemaId, tableId));
  }
  await WaitForIndexes(job.schemaId);
  await Disconnect();
}

const info = Logger.Info.bind(Logger);
Logger.Info = (...args: unknown[]) => {
  if (String(args[0]).startsWith("waiting for another process")) {
    void Report({ kind: "waiting" });
  }
  info(...args);
};

process.once("message", (job: ConvergingJob) => {
  void Converge(job)
    .then(
      () => Report({ kind: "converged" }),
      (err: unknown) => Report({ kind: "failed", reason: String(err) }),
    )
    .then(() => process.exit());
});
void Report({ kind: "ready" });
