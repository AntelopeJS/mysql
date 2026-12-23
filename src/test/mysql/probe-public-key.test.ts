import { expect } from "chai";
import { type RowDataPacket, createConnection } from "mysql2/promise";
import { randomBytes } from "node:crypto";

import { GetOptions } from "../../config";
import { DetectDialect } from "../../dialect";
import { probe } from "../../probe";
import { TIMEOUT_MS, Unaborted } from "../unit/probe-fixture";

const DATABASE = "probe_public_key";
const SECRET = randomBytes(6).toString("hex");

describe("probe, signing in to MySQL as an account the server checks with its RSA public key", function () {
  this.timeout(30_000);
  const admin = new URL(GetOptions().url ?? "");
  const accounts: string[] = [];

  async function AsAdmin(statements: readonly string[]) {
    const connection = await createConnection(admin.toString());
    try {
      const rows: RowDataPacket[][] = [];
      for (const statement of statements) {
        const [answer] = await connection.query<RowDataPacket[]>(statement);
        rows.push(answer);
      }
      return rows;
    } finally {
      await connection.end();
    }
  }

  async function UncachedAccount(): Promise<string> {
    const user = `probe_key_${randomBytes(4).toString("hex")}`;
    accounts.push(user);
    await AsAdmin([
      `CREATE USER '${user}'@'%' IDENTIFIED WITH caching_sha2_password BY '${SECRET}'`,
      `GRANT SELECT ON ${DATABASE}.* TO '${user}'@'%'`,
    ]);
    return user;
  }

  async function Probe(query: string) {
    const user = await UncachedAccount();
    return probe({
      url: `mysql://${user}:${SECRET}@${admin.hostname}:${admin.port || 3306}/${DATABASE}${query}`,
      timeoutMs: TIMEOUT_MS,
      signal: Unaborted(),
    });
  }

  before(async function () {
    const [version] = await AsAdmin(["SELECT VERSION() AS version"]);
    if (DetectDialect(String(version?.[0]?.version)) !== "mysql") {
      this.skip();
    }
    await AsAdmin([
      `DROP DATABASE IF EXISTS ${DATABASE}`,
      `CREATE DATABASE ${DATABASE}`,
    ]);
  });

  after(() =>
    AsAdmin([
      `DROP DATABASE IF EXISTS ${DATABASE}`,
      ...accounts.map((user) => `DROP USER IF EXISTS '${user}'@'%'`),
    ]),
  );

  it("refuses a URL that does not opt in, naming ssl, serverPublicKey and allowPublicKeyRetrieval", async () => {
    const answer = await Probe("");
    expect(answer).to.include({ outcome: "refused", refusal: "other" });
    expect(answer)
      .to.have.property("message")
      .that.matches(
        /\bssl\b.*\bserverPublicKey\b.*\ballowPublicKeyRetrieval=true/,
      );
  });

  it("signs in with allowPublicKeyRetrieval=true", async () => {
    expect(await Probe("?allowPublicKeyRetrieval=true")).to.include({
      outcome: "signed-in",
      canRead: true,
    });
  });

  it("signs in with the server's public key as serverPublicKey", async () => {
    const [status] = await AsAdmin([
      "SHOW STATUS LIKE 'Caching_sha2_password_rsa_public_key'",
    ]);
    const key = String(status?.[0]?.Value);
    expect(
      await Probe(`?serverPublicKey=${encodeURIComponent(key)}`),
    ).to.include({ outcome: "signed-in", canRead: true });
  });

  it("signs in over TLS with ssl", async function () {
    const [tls] = await AsAdmin(["SELECT @@tls_version AS versions"]);
    if (!tls?.[0]?.versions) {
      this.skip();
    }
    const ssl = encodeURIComponent('{"rejectUnauthorized":false}');
    expect(await Probe(`?ssl=${ssl}`)).to.include({
      outcome: "signed-in",
      canRead: true,
    });
  });
});
