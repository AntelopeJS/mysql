import { once } from "node:events";
import path from "node:path";
import { Worker } from "node:worker_threads";

import { expect } from "chai";

const SOURCES = path.join(__dirname, "..", "..");

/** Writes a pattern as `LIKE` tests, and posts the statement or why the pattern is refused. */
const TRANSLATE_SCRIPT = `
const { parentPort, workerData } = require("node:worker_threads");
const { DIALECTS } = require(workerData.sources + "/dialect");
const { Bind, sql } = require(workerData.sources + "/statement");
const { spelling, sql: { scalar } } = DIALECTS.sqlserver;
try {
  const test = scalar.regex.matchesLiteral(sql\`t.[name]\`, workerData.pattern);
  parentPort.postMessage(JSON.stringify(Bind(test, spelling)));
} catch (error) {
  parentPort.postMessage(error.cause.message);
}
`;

/** What a thread of its own answers within ten seconds. */
async function Translated(pattern: string): Promise<string> {
  const worker = new Worker(TRANSLATE_SCRIPT, {
    eval: true,
    workerData: { sources: SOURCES, pattern },
  });
  const answers: string[] = [];
  worker.on("message", (answer: string) => answers.push(answer));
  try {
    await once(worker, "exit", { signal: AbortSignal.timeout(10_000) });
  } finally {
    await worker.terminate();
  }
  return answers.join();
}

const HUGE = "9".repeat(16);
const PAST_EVERY_NUMBER = "9".repeat(400);

describe("A repeat count in a pattern SQL Server tests with LIKE", function () {
  this.timeout(60_000);

  for (const [name, repeated] of [
    ["an empty group", `(){${HUGE}}`],
    ["an empty group, at least so often", `(){${HUGE},}`],
    [
      "an empty group, more often than a number tells",
      `(){${PAST_EVERY_NUMBER}}`,
    ],
    ["a group of what is repeated no times", `(x{0}){${HUGE}}`],
    ["a repeated empty group", `((){${HUGE}}){${HUGE}}`],
  ]) {
    it(`asks for nothing on ${name}`, async () => {
      const without = await Translated("^ab$");
      expect(without).to.contain(" LIKE ");
      expect(await Translated(`^a${repeated}b$`)).to.equal(without);
    });
  }

  it("is refused past the characters a LIKE pattern names, and taken up to them", async () => {
    expect(await Translated("^a{400}$")).to.equal(
      await Translated(`^${"a".repeat(400)}$`),
    );
    for (const count of ["401", HUGE, PAST_EVERY_NUMBER]) {
      expect(await Translated(`^a{${count}}$`)).to.equal(
        "stands for too many texts",
      );
    }
  });

  it("is read once, however many digits stand before a brace that never closes", async () => {
    expect(await Translated(`a{${"1".repeat(1_000_000)}`)).to.equal(
      "stands for too many texts",
    );
  });
});
