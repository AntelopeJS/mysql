import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "chai";
import type { ProbeAnswer } from "@antelopejs/interface-database-catalog";

import { probe } from "../../probe";

const TIMEOUT_MS = 5000;

function Probed(url: string, signal = new AbortController().signal) {
  return probe({ url, timeoutMs: TIMEOUT_MS, signal });
}

describe("probe, of a SQLite URL", () => {
  let folder: string;

  before(() => {
    folder = mkdtempSync(path.join(tmpdir(), "ajs-probe-"));
  });

  after(() => rmSync(folder, { recursive: true, force: true }));

  it("refuses a path with no file as an unknown database, and makes none", async () => {
    const file = path.join(folder, "missing.db");
    expect(await Probed(`sqlite:${file}`)).to.include({
      outcome: "refused",
      refusal: "database",
    } satisfies Partial<ProbeAnswer>);
    expect(existsSync(file)).to.equal(false);
  });

  it("refuses a file that is no database, saying so", async () => {
    const file = path.join(folder, "notes.txt");
    writeFileSync(file, "not a database, though longer than SQLite's header");
    const answer = await Probed(`sqlite:${file}`);
    expect(answer).to.include({ outcome: "refused", refusal: "database" });
    expect("message" in answer && answer.message).to.match(/not a database/);
  });

  it("answers a database in memory as one it can read and write", async () => {
    expect(await Probed("sqlite::memory:")).to.include({
      outcome: "signed-in",
      canRead: true,
      canWrite: true,
    });
  });

  it("answers unreachable once its signal has aborted", async () => {
    expect(await Probed("sqlite::memory:", AbortSignal.abort())).to.include({
      outcome: "unreachable",
    });
  });
});
