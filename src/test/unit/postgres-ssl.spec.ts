import path from "node:path";
import { execFile } from "node:child_process";
import { Socket } from "node:net";

import { expect } from "chai";

import { AssertUsable } from "../../dialect/postgres/driver/ssl";
import type { PostgresPoolSettings } from "../../dialect/postgres/options";
import { Serve } from "./probe-fixture";

const BASE = "postgres://reader:secret@client-db/erp";

/** Values `pg` keeps as text and then fails on, outside any promise, once TLS starts. */
const UNUSABLE = ["false", "require", "abc", "FALSE"];

/** Values `pg` turns into a TLS setting or skips, and a text `sslmode` replaces before `pg` reads it. */
const USABLE = [
  "ssl=true",
  "ssl=1",
  "ssl=0",
  "ssl=",
  "ssl=no-verify",
  "sslmode=require&ssl=false",
];

/**
 * Connects in a process of its own, with the options it is given as JSON, and prints how it ended.
 * The process this spec runs in may host a constructed adapter that `Connect` would disconnect.
 */
const CONNECT_SCRIPT = `
const { Connect, Disconnect } = require(process.argv[1]);
Connect(JSON.parse(process.argv[2])).then(
  () => Disconnect().then(() => console.log("connected")),
  (err) => console.log("refused: " + err.message),
);
`;

const CONNECTION_MODULE = path.join(__dirname, "..", "..", "connection.js");

interface Ending {
  readonly failed: boolean;
  readonly output: string;
}

function ConnectElsewhere(optionsJson: string): Promise<Ending> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["-e", CONNECT_SCRIPT, CONNECTION_MODULE, optionsJson],
      { timeout: 10_000 },
      (error, stdout, stderr) => {
        resolve({ failed: error !== null, output: `${stdout}${stderr}` });
      },
    );
  });
}

/** Where an unusable `ssl` can come from, the source the refusal must name, and the options as JSON. */
function UnusableConfigs(port: number): [string, string][] {
  const url = `postgres://reader:secret@127.0.0.1:${port}/erp`;
  const unusable = `${url}?ssl=false`;
  return [
    ['config.url sets ssl to "false"', JSON.stringify({ url: unusable })],
    [
      'config.url sets ssl to "false"',
      JSON.stringify({ url: unusable, pool: { connectionString: url } }),
    ],
    [
      'config.pool.connectionString sets ssl to "false"',
      JSON.stringify({ url, pool: { connectionString: unusable } }),
    ],
    [
      'config.pool.connectionString sets ssl to "false"',
      JSON.stringify({ url, pool: { connectionString: unusable, ssl: false } }),
    ],
    [
      'config.pool.ssl is "false"',
      JSON.stringify({ url, pool: { ssl: "false" } }),
    ],
    ["config.pool.ssl is 1", JSON.stringify({ url, pool: { ssl: 1 } })],
  ];
}

function Check(url: string, pool: PostgresPoolSettings = {}): () => void {
  return () => AssertUsable(url, pool);
}

describe("an ssl value pg cannot use", function () {
  this.timeout(60_000);

  it("fails at start against a server that accepts TLS, naming the value, and the process lives", async () => {
    const server = await Serve((socket) => {
      socket.on("data", () => socket.write("S"));
    });
    try {
      for (const [source, optionsJson] of UnusableConfigs(server.port)) {
        const ending = await ConnectElsewhere(optionsJson);
        expect(ending.failed, ending.output).to.equal(false);
        expect(ending.output).to.contain(`refused: ${source}, `);
      }
      expect(server.accepted()).to.equal(0);
    } finally {
      await server.close();
    }
  });

  for (const value of UNUSABLE) {
    it(`is refused for ssl=${value} in the url, naming it`, () => {
      expect(Check(`${BASE}?ssl=${value}`)).to.throw(
        `config.url sets ssl to "${value}"`,
      );
    });
  }

  it("is refused for a pool.ssl of another type, naming it", () => {
    for (const [ssl, shown] of [
      [Symbol("x"), "Symbol(x)"],
      [BigInt(1), "1"],
    ] as const) {
      const pool = Object.fromEntries([["ssl", ssl]]);
      expect(Check(BASE, pool)).to.throw(`config.pool.ssl is ${shown}, `);
    }
  });
});

describe("an ssl value pg can use", () => {
  it("is accepted without calling a pool.stream factory", () => {
    let calls = 0;
    const stream = () => {
      calls += 1;
      return new Socket();
    };
    expect(Check(BASE, { stream })).to.not.throw();
    expect(calls).to.equal(0);
  });

  it("is accepted for a socket URL with ssl=true, which pg converts", () => {
    expect(
      Check("socket:///var/run/postgresql?db=erp&ssl=true"),
    ).to.not.throw();
  });

  it("is accepted for pool.ssl set to true or false", () => {
    for (const ssl of [true, false]) {
      expect(Check(BASE, { ssl })).to.not.throw();
    }
  });

  for (const query of USABLE) {
    it(`is accepted for ${query}`, () => {
      expect(Check(`${BASE}?${query}`)).to.not.throw();
    });
  }
});
