import path from "node:path";
import { expect } from "chai";

import { GetOptions, SetOptions } from "../../config";
import { LocationOf } from "../../dialect/sqlite/options";
import { WithOptions } from "./spec-fixture";

function FileOf(url: string): string {
  const location = LocationOf(url);
  return location.kind === "file" ? location.file : location.kind;
}

describe("A SQLite URL", () => {
  it("names a file by a path from the working directory or from the root, with or without //", () => {
    const relative = path.resolve("data", "app.db");
    const absolute = path.resolve("/var/lib/app.db");
    const files = {
      "sqlite:data/app.db": relative,
      "sqlite:./data/app.db": relative,
      "file:data/app.db": relative,
      "sqlite:/var/lib/app.db": absolute,
      "sqlite:///var/lib/app.db": absolute,
      "SQLITE:/var/lib/app.db": absolute,
      "sqlite:/var/lib/app.db?mode=ro#x": absolute,
      "sqlite:/var/lib/my%20app.db": path.resolve("/var/lib/my app.db"),
    };
    for (const [url, file] of Object.entries(files)) {
      expect(FileOf(url), url).to.equal(file);
    }
  });

  it("names the memory of the process by its own name", () => {
    expect(FileOf("sqlite::memory:")).to.equal("memory");
    expect(FileOf("sqlite://:memory:")).to.equal("memory");
  });

  it("is refused where it names nothing", () => {
    expect(() => LocationOf("sqlite:")).to.throw("names no file");
    expect(() => LocationOf("sqlite://")).to.throw("names no file");
  });
});

describe("SetOptions on SQLite", () => {
  const url = "sqlite::memory:";

  it("takes a pool option left undefined for one that is not set", () => {
    const pool = { connectionLimit: undefined, lockTimeoutMs: undefined };
    WithOptions({ url, pool }, () => {
      expect(GetOptions().pool).to.deep.equal(pool);
    });
  });

  it("refuses a pool option of another engine, naming it and the ones it takes", () => {
    expect(() => SetOptions({ url, pool: { max: 5 } })).to.throw(
      "pool.max cannot be set on SQLite, which takes lockTimeoutMs and connectionLimit",
    );
  });

  it("refuses a count below 1 or that is no whole number", () => {
    for (const lockTimeoutMs of [0, -1, 1.5, Number.NaN]) {
      expect(
        () => SetOptions({ url, pool: { lockTimeoutMs } }),
        String(lockTimeoutMs),
      ).to.throw("pool.lockTimeoutMs");
    }
  });

  it("refuses a statement timeout, which nothing could apply, and takes 0", () => {
    expect(() => SetOptions({ url, statementTimeoutMs: 5000 })).to.throw(
      "statementTimeoutMs",
    );
    WithOptions({ url, statementTimeoutMs: 0 }, () => {
      expect(GetOptions().statementTimeoutMs).to.equal(0);
    });
  });
});
