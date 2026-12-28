import { once } from "node:events";
import net from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { expect } from "chai";

import { GetOptions } from "../../config";
import { Open as OpenPostgres } from "../../dialect/postgres/driver";
import { Closed } from "../../dialect/sockets";
import { Open as OpenSqlServer } from "../../dialect/sqlserver/driver";
import type { Driver, HeldConnection } from "../../driver";
import { InstancePools } from "../../instance-pools";
import { Serve } from "./probe-fixture";
import { WithOptions } from "./spec-fixture";

/** How long the server takes to close its side of a connection the client ended. */
const SERVER_CLOSES_MS = 30;

/** Past the 5 s a driver gives the server to close its side, with room to spare. */
const CUT_TIMEOUT_MS = 20_000;

/** Far longer than a request of these pools takes to be served or refused. */
const SETTLED_MS = 1000;

const ENDED =
  "Error: the PostgreSQL pool ended before it had a connection to give, so nothing ran";

/** `AuthenticationOk`, then `ReadyForQuery` outside a transaction. */
const SIGNED_IN = Buffer.from("R\0\0\0\x08\0\0\0\0Z\0\0\0\x05I", "latin1");
/** `CommandComplete`, then `ReadyForQuery`. */
const ANSWERED = Buffer.from("C\0\0\0\x08SET\0Z\0\0\0\x05I", "latin1");
const QUERY = "Q".charCodeAt(0);

/** Answers a chunk a client sent, and tells of the database once the client named it. */
type Protocol = (
  socket: net.Socket,
  chunk: Buffer,
  named: (database: string) => void,
) => void;

/** As much of PostgreSQL's protocol as a pool that opens and ends asks for. */
const PostgresProtocol: Protocol = (socket, chunk, named) => {
  const [, database] =
    /database\0([^\0]+)/.exec(chunk.toString("latin1")) ?? [];
  if (database !== undefined) {
    named(database);
    socket.write(SIGNED_IN);
  } else if (chunk[0] === QUERY) {
    socket.write(ANSWERED);
  }
};

const TDS_HEADER_BYTES = 8;
const LOGIN = 0x10;
const PRELOGIN = 0x12;
/** Where a sign-in says at which byte its database starts, and then how many UTF-16 units it has. */
const LOGIN_DATABASE = TDS_HEADER_BYTES + 68;

/** One packet of a server's answer, whole. */
function TdsAnswer(...tokens: string[]): Buffer {
  const body = Buffer.from(tokens.join(""), "hex");
  const header = Buffer.from([4, 1, 0, 0, 0, 0, 1, 0]);
  header.writeUInt16BE(TDS_HEADER_BYTES + body.length, 2);
  return Buffer.concat([header, body]);
}

const DONE = "fd000000000000000000000000";
/** `LOGINACK` of TDS 7.4, from a server with no name. */
const ACCEPTED = "ad0a0001740000040010000000";
/** The one option `ENCRYPTION`, which the server does not support. */
const UNENCRYPTED = "0100060001ff02";

/** As much of SQL Server's protocol: every request is answered as done, with no row. */
const SqlServerProtocol: Protocol = (socket, chunk, named) => {
  if (chunk[0] === PRELOGIN) {
    socket.write(TdsAnswer(UNENCRYPTED));
  } else if (chunk[0] === LOGIN) {
    const start = TDS_HEADER_BYTES + chunk.readUInt16LE(LOGIN_DATABASE);
    const units = chunk.readUInt16LE(LOGIN_DATABASE + 2);
    named(chunk.toString("utf16le", start, start + units * 2));
    socket.write(TdsAnswer(ACCEPTED, DONE));
  } else {
    socket.write(TdsAnswer(DONE));
  }
};

/** Writes down each connection as its client names a database, and as the server closes it. */
function Listen(socket: net.Socket, speak: Protocol, log: string[]): void {
  let database = "";
  socket.on("data", (chunk: Buffer) => {
    speak(socket, chunk, (name) => {
      database = name;
      log.push(`open ${database}`);
    });
  });
  socket.on("end", () => {
    void pause(SERVER_CLOSES_MS).then(() => {
      log.push(`close ${database}`);
      socket.end();
    });
  });
}

const ENGINES: readonly {
  readonly name: string;
  readonly speak: Protocol;
  readonly open: (port: number, database: string) => Promise<Driver>;
}[] = [
  {
    name: "PostgreSQL",
    speak: PostgresProtocol,
    open: (port, database) =>
      WithOptions(
        { url: `postgres://reader@127.0.0.1:${port}/${database}` },
        () => OpenPostgres({ ...GetOptions(), pool: {} }),
      ),
  },
  {
    name: "SQL Server",
    speak: SqlServerProtocol,
    open: (port, database) =>
      WithOptions(
        {
          mode: "external",
          url: `sqlserver://reader:secret@127.0.0.1:${port}/${database}?encrypt=false`,
        },
        () => OpenSqlServer({ ...GetOptions(), pool: {} }),
      ),
  },
];

/** What became of a request for a connection, once it had time to settle. */
function Outcome(request: Promise<HeldConnection>): Promise<string> {
  return Promise.race([
    request.then(() => "served", String),
    pause(SETTLED_MS, "still waiting"),
  ]);
}

describe("a PostgreSQL pool that ends while requests wait for a connection", () => {
  async function OnPool(
    max: number,
    work: (driver: Driver) => Promise<void>,
  ): Promise<void> {
    const server = await Serve(
      (socket) => Listen(socket, PostgresProtocol, []),
      undefined,
      true,
    );
    try {
      const url = `postgres://reader@127.0.0.1:${server.port}/a`;
      await work(
        await WithOptions({ url }, () =>
          OpenPostgres({ ...GetOptions(), pool: { max } }),
        ),
      );
    } finally {
      await server.close();
    }
  }

  it("refuses the ones in its queue at once, and serves the one it opens a connection for", async () => {
    await OnPool(2, async (driver) => {
      const held = await driver.acquire();
      const opening = driver.acquire();
      const queued = [driver.acquire(), driver.acquire()];
      const ended = driver.end();
      expect(await Promise.all(queued.map(Outcome))).to.deep.equal([
        ENDED,
        ENDED,
      ]);
      expect(await Outcome(opening)).to.equal("served");
      held.release();
      (await opening).release();
      await ended;
    });
  });

  it("refuses the one it was about to give an idle connection", async () => {
    await OnPool(1, async (driver) => {
      const request = driver.acquire();
      const ended = driver.end();
      expect(await Outcome(request)).to.equal(ENDED);
      await ended;
    });
  });
});

describe("an instance pool that ends", () => {
  for (const { name, speak, open } of ENGINES) {
    it(`has closed its sockets to ${name} before another opens in its place`, async () => {
      const log: string[] = [];
      const server = await Serve(
        (socket) => Listen(socket, speak, log),
        undefined,
        true,
      );
      const pools = new InstancePools(
        { maxOpenPools: 1, poolIdleMs: 60_000 },
        (database) => open(server.port, database),
      );
      try {
        for (const database of ["a", "b", "a"]) {
          (await pools.lease(database)).release();
        }
        await pools.end();
        expect(log).to.deep.equal([
          "open a",
          "close a",
          "open b",
          "close b",
          "open a",
          "close a",
        ]);
      } finally {
        await server.close();
      }
    });
  }

  it("cuts the connection that listens for changes when the server never closes its side", async function () {
    this.timeout(CUT_TIMEOUT_MS);
    const server = await Serve(
      (socket) => {
        socket.on("data", (chunk: Buffer) => {
          PostgresProtocol(socket, chunk, () => undefined);
        });
      },
      undefined,
      true,
    );
    const sockets: net.Socket[] = [];
    const stream = () => {
      const socket = new net.Socket();
      sockets.push(socket);
      return socket;
    };
    try {
      const url = `postgres://reader@127.0.0.1:${server.port}/a`;
      const driver = await WithOptions({ url }, () =>
        OpenPostgres({ ...GetOptions(), pool: { stream } }),
      );
      const stop = await driver.listen?.("changes", () => undefined);
      await stop?.();
      await driver.end();
      expect(sockets.map((socket) => socket.destroyed)).to.deep.equal([
        true,
        true,
      ]);
    } finally {
      await server.close();
    }
  });

  it("cuts a socket whose server never closes its side", async () => {
    const server = await Serve(() => undefined, undefined, true);
    const socket = net.connect(server.port, "127.0.0.1");
    try {
      await once(socket, "connect");
      socket.end();
      const told: Error[] = [];
      await Closed([socket], (error) => told.push(error), SERVER_CLOSES_MS);
      expect(socket.destroyed).to.equal(true);
      expect(told).to.have.length(1);
    } finally {
      await server.close();
    }
  });
});
