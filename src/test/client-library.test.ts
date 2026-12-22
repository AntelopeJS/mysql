import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { expect } from "chai";

import { GetOptions } from "../config";
import { SCHEMA_VARIABLE, URL_VARIABLE } from "./contention-schema";
import { OnPostgres } from "./native-sql";

const CHILD = path.join(__dirname, "client-library-child.js");

describe("the client library a project loads", function () {
  this.timeout(30_000);

  it("is the one of the engine its URL names, and never the other", async () => {
    const { stdout } = await promisify(execFile)(process.execPath, [CHILD], {
      env: {
        ...process.env,
        [URL_VARIABLE]: GetOptions().url,
        [SCHEMA_VARIABLE]: "client-library",
      },
    });
    expect(stdout.split("\n").at(-1)).to.equal(OnPostgres() ? "pg" : "mysql2");
  });
});
