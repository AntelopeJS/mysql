import { expect } from "chai";
import type { ProbeAnswer } from "@antelopejs/interface-database-catalog";

import { probe } from "../../probe";
import { READER_PASSWORD } from "../fixture";
import { ClosedPort, StartRecordingServer, StartRelayTo } from "../relays";
import { Altered, OwnerUrl, RunAsOwner } from "./owner";

const TIMEOUT_MS = 5000;

/** Short, so an answer the server never gives shows as one far past it. */
const BOUND_MS = 500;

const LOGIN = { reader: "probe_reader", blind: "probe_blind" } as const;
const TRUST = "trustServerCertificate";

function Probed(
  url: string,
  timeoutMs = TIMEOUT_MS,
  signal = new AbortController().signal,
): Promise<ProbeAnswer> {
  return probe({ url, timeoutMs, signal });
}

function LoginUrl(user: string, password = READER_PASSWORD): string {
  return Altered(OwnerUrl(), (target) => {
    target.username = user;
    target.password = password;
  });
}

function OnPort(port: number): string {
  return Altered(LoginUrl(LOGIN.reader), (target) => {
    target.hostname = "127.0.0.1";
    target.port = String(port);
  });
}

const DROP_LOGINS = Object.values(LOGIN).flatMap((name) => [
  `IF USER_ID('${name}') IS NOT NULL DROP USER ${name}`,
  `IF SUSER_ID('${name}') IS NOT NULL DROP LOGIN ${name}`,
]);

const MAKE_LOGINS = Object.values(LOGIN).flatMap((name) => [
  `CREATE LOGIN ${name} WITH PASSWORD = '${READER_PASSWORD}', CHECK_POLICY = OFF`,
  `CREATE USER ${name} FOR LOGIN ${name}`,
]);

describe("probe, of a SQL Server URL", function () {
  this.timeout(60_000);

  before(() =>
    RunAsOwner(
      ...DROP_LOGINS,
      ...MAKE_LOGINS,
      `GRANT SELECT ON sales.countries TO ${LOGIN.reader}`,
      `DENY SELECT ON SCHEMA::sales TO ${LOGIN.blind}`,
      `GRANT VIEW DEFINITION ON sales.countries TO ${LOGIN.blind}`,
    ),
  );
  after(() => RunAsOwner(...DROP_LOGINS));

  it("answers a login that may only read, and one that sees a table it may not read", async () => {
    expect(await Probed(LoginUrl(LOGIN.reader))).to.include({
      outcome: "signed-in",
      user: LOGIN.reader,
      canRead: true,
      canWrite: false,
    });
    expect(await Probed(LoginUrl(LOGIN.blind))).to.include({
      outcome: "signed-in",
      canRead: false,
      canWrite: false,
    });
  });

  it("refuses a wrong password, and a login the server does not have, as credentials", async () => {
    for (const url of [
      LoginUrl(LOGIN.reader, "not-the-password"),
      LoginUrl("probe_nobody"),
    ]) {
      expect(await Probed(url)).to.deep.equal({
        outcome: "refused",
        refusal: "credentials",
        message: "wrong user or password (ELOGIN)",
      });
    }
  });

  it("refuses a database the server does not have as an unknown database", async () => {
    const url = Altered(LoginUrl(LOGIN.reader), (target) => {
      target.pathname = "/antelopejs_missing";
    });
    expect(await Probed(url)).to.deep.equal({
      outcome: "refused",
      refusal: "database",
      message:
        "the database does not exist, or the user may not connect to it (ELOGIN)",
    });
  });

  it("refuses a certificate no authority signed, and says which setting accepts it", async () => {
    const asked = Altered(LoginUrl(LOGIN.reader), (target) => {
      target.searchParams.set(TRUST, "false");
    });
    const silent = Altered(LoginUrl(LOGIN.reader), (target) => {
      target.searchParams.delete(TRUST);
    });
    for (const url of [asked, silent]) {
      const answer = await Probed(url);
      expect(answer).to.include({ outcome: "refused", refusal: "other" });
      expect("message" in answer && answer.message).to.match(
        /certificate is not one this machine trusts: .* trustServerCertificate=true .*\(\w+\)$/,
      );
    }
  });

  it("signs in without TLS where the URL says encrypt=false", async () => {
    const url = Altered(LoginUrl(LOGIN.reader), (target) => {
      target.search = "?encrypt=false";
    });
    expect(await Probed(url)).to.include({ outcome: "signed-in" });
  });

  it("refuses a URL it cannot read before it connects", async () => {
    const server = await StartRecordingServer();
    try {
      for (const query of ["encrypt=perhaps", "sslmode=require"]) {
        const url = Altered(OnPort(server.port), (target) => {
          target.search = `?${query}`;
        });
        expect(await Probed(url), query).to.include({
          outcome: "refused",
          refusal: "other",
        });
      }
      expect(server.connections()).to.equal(0);
    } finally {
      await server.close();
    }
  });
});

describe("probe, of a SQL Server that does not answer", function () {
  this.timeout(60_000);

  it("answers a port nothing listens on as unreachable, with the reason", async () => {
    const answer = await Probed(OnPort(await ClosedPort()));
    expect(answer.outcome).to.equal("unreachable");
    expect("message" in answer && answer.message).to.contain("ECONNREFUSED");
  });

  it("answers within its bound where the server never does, and leaves no connection open", async () => {
    const relay = await StartRelayTo(
      Number(new URL(OwnerUrl()).port),
      (_chunk, fromClient) => !fromClient,
    );
    try {
      const started = performance.now();
      const answer = await Probed(OnPort(relay.port), BOUND_MS);
      expect(answer.outcome).to.equal("unreachable");
      expect(performance.now() - started).to.be.lessThan(BOUND_MS * 4);
      expect(await relay.openAfter(BOUND_MS * 4)).to.equal(0);
    } finally {
      await relay.close();
    }
  });

  it("answers as soon as its signal aborts, though the server is silent", async () => {
    const relay = await StartRelayTo(
      Number(new URL(OwnerUrl()).port),
      (_chunk, fromClient) => !fromClient,
    );
    try {
      const started = performance.now();
      const answer = await Probed(
        OnPort(relay.port),
        TIMEOUT_MS,
        AbortSignal.timeout(BOUND_MS),
      );
      expect(answer).to.deep.equal({
        outcome: "unreachable",
        message: "The probe was aborted.",
      });
      expect(performance.now() - started).to.be.lessThan(BOUND_MS * 4);
      expect(await relay.openAfter(BOUND_MS * 4)).to.equal(0);
    } finally {
      await relay.close();
    }
  });
});
