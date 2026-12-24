import path from "node:path";
import { on } from "node:events";
import { type ChildProcess, fork } from "node:child_process";

import type { ConvergingJob, ConvergingReport } from "./converging-child";

/** A process of its own that converges one schema, as another instance of a project does. */
export class ConvergingProcess {
  private readonly child: ChildProcess = fork(
    path.join(__dirname, "converging-child.js"),
  );
  private readonly reports: AsyncIterator<ConvergingReport[], undefined> = on(
    this.child,
    "message",
  );

  /** Waits until it has loaded, so a job starts at once. */
  public ready(): Promise<string> {
    return this.until("ready");
  }

  public start(job: ConvergingJob): void {
    this.child.send(job);
  }

  /** Waits until it finds a lock another process holds. */
  public waiting(): Promise<string> {
    return this.until("waiting");
  }

  /** How its job ended: `converged`, or the reason it failed. */
  public ended(): Promise<string> {
    return this.until("converged");
  }

  private async until(kind: ConvergingReport["kind"]): Promise<string> {
    for (;;) {
      const { value } = await this.reports.next();
      if (value === undefined) {
        return "its messages ended";
      }
      const [report] = value;
      if (report.kind === "failed") {
        return report.reason;
      }
      if (report.kind === kind) {
        return kind;
      }
    }
  }
}
