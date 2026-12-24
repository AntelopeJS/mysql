import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { expect } from "chai";
import { ListRelations } from "@antelopejs/interface-database-catalog";

import { GetOptions } from "../config";
import { probe } from "../probe";
import { PerFamily } from "../test/native-sql";

const TIMEOUT_MS = 5000;

const run = promisify(execFile);

/**
 * Blocks every `@antelopejs/` package and the client library named last, requires the built probe
 * and prints its answer.
 */
const PLAIN_NODE_SCRIPT = `
const [, probeFile, url, foreign] = process.argv;
const Module = require("node:module");
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@antelopejs/") || request.split("/")[0] === foreign) throw new Error("required " + request);
  return resolve.call(this, request, ...rest);
};
require(probeFile).probe({ url, timeoutMs: 5000, signal: new AbortController().signal })
  .then((answer) => process.stdout.write(JSON.stringify(answer)));
`;

describe("probe, beside the catalog", function () {
  this.timeout(TIMEOUT_MS * 3);

  it("answers the access the catalog lists for the account the instance connects as", async () => {
    const relations = await ListRelations(["sales"]);
    const { url } = GetOptions();
    const name = decodeURIComponent(new URL(url).username);
    const answer = await probe({
      url,
      timeoutMs: TIMEOUT_MS,
      signal: new AbortController().signal,
    });
    expect(answer).to.deep.include({
      outcome: "signed-in",
      ...PerFamily<{ user?: string }>({
        mysql: { user: `${name}@%` },
        postgres: { user: name },
        sqlite: {},
        sqlserver: { user: name },
      }),
      canRead:
        relations.length === 0 ||
        relations.some((relation) => relation.unmappable === undefined),
      canWrite: relations.some(
        ({ writes }) => writes.insert || writes.update || writes.delete,
      ),
    });
  });

  it("answers from a plain Node process that has no @antelopejs package and only the engine's client library", async () => {
    const { stdout } = await run(process.execPath, [
      "-e",
      PLAIN_NODE_SCRIPT,
      path.join(__dirname, "..", "probe.js"),
      GetOptions().url,
      PerFamily({
        mysql: "pg",
        postgres: "mysql2",
        sqlite: "pg",
        sqlserver: "pg",
      }),
    ]);
    expect(JSON.parse(stdout)).to.include({
      outcome: "signed-in",
      canRead: true,
      canWrite: true,
    });
  });
});
