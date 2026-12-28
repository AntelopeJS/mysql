import { expect } from "chai";
import { randomBytes } from "node:crypto";

import { probe } from "../../probe";
import {
  EXPIRING_TIMEOUT_MS,
  type FakeServer,
  TIMEOUT_MS,
  Unaborted,
} from "./probe-fixture";
import {
  type ClientLine,
  HandshakeServer,
  SSL_CAPABILITY,
} from "./probe-handshake";

const SECRET = `pem-${randomBytes(6).toString("hex")}`;

/** A device whose content never ends, which a synchronous read would never finish. */
const DEVICE = "/dev/zero";

/** A server that offers TLS and reads whatever the client sends until it closes. */
function TlsServer(lines: ClientLine[]): Promise<FakeServer> {
  return HandshakeServer(
    "mysql_native_password",
    async (line) => {
      lines.push(line);
      while ((await line.next()) !== undefined) {
        continue;
      }
    },
    SSL_CAPABILITY,
  );
}

function Probe(port: number, query: string) {
  return probe({
    url: `mysql://probe:pw@127.0.0.1:${port}/shop?${query}`,
    timeoutMs: EXPIRING_TIMEOUT_MS,
    signal: Unaborted(),
  });
}

describe("probe, with TLS options that name local files", function () {
  this.timeout(TIMEOUT_MS * 10);

  it("answers within the timeout when the URL's ssl ca or socketPath names a device", async () => {
    const server = await TlsServer([]);
    try {
      for (const query of [
        `ssl=${encodeURIComponent(JSON.stringify({ ca: DEVICE }))}`,
        `socketPath=${encodeURIComponent(DEVICE)}`,
      ]) {
        const started = performance.now();
        const answer = await Probe(server.port, query);
        expect(performance.now() - started, query).to.be.lessThan(
          TIMEOUT_MS * 2,
        );
        expect(answer.outcome, query).to.not.equal("signed-in");
      }
    } finally {
      await server.close();
    }
  });

  it("refuses a URL whose ssl presents a client certificate, before connecting", async () => {
    const server = await TlsServer([]);
    try {
      for (const option of ["cert", "key", "pfx", "passphrase"]) {
        const answer = await Probe(
          server.port,
          `ssl=${encodeURIComponent(JSON.stringify({ [option]: SECRET }))}`,
        );
        expect(answer, option).to.include({
          outcome: "refused",
          refusal: "other",
        });
      }
      expect(server.accepted()).to.equal(0);
    } finally {
      await server.close();
    }
  });
});
