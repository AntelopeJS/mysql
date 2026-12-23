import { expect } from "chai";

import { SetOptions } from "../../config";
import { ConfigurationOf } from "../../dialect/sqlserver/options";

describe("A SQL Server URL", () => {
  it("names the server, its port, the database, and who signs in", () => {
    expect(
      ConfigurationOf("sqlserver://app:p%40ss@db.example:1444/sho%70", {}),
    ).to.deep.equal({
      server: "db.example",
      authentication: {
        type: "default",
        options: { userName: "app", password: "p@ss" },
      },
      options: { packetSize: 16_383, database: "shop", port: 1444 },
    });
  });

  it("defaults to the server's port, and leaves the port of a named instance to the server", () => {
    const { options } = ConfigurationOf("mssql://app:x@db/shop", {});
    expect(options.port).to.equal(1433);
    const named = ConfigurationOf(
      "sqlserver://app:x@db/shop?instanceName=REPORTS",
      {},
    );
    expect(named.options).to.deep.equal({
      packetSize: 16_383,
      instanceName: "REPORTS",
      database: "shop",
      port: undefined,
    });
  });

  it("wins over the same setting of the pool, whatever the case of its name", () => {
    const url =
      "sqlserver://app:x@db/shop?ENCRYPT=strict&trustservercertificate=false";
    const { options } = ConfigurationOf(url, {
      encrypt: false,
      trustServerCertificate: true,
      connectTimeout: 5000,
      packetSize: 8192,
    });
    expect(options).to.include({
      packetSize: 8192,
      encrypt: "strict",
      trustServerCertificate: false,
      connectTimeout: 5000,
    });
  });

  it("signs in with the account of a domain where it names one", () => {
    const { authentication } = ConfigurationOf(
      "sqlserver://app:x@db/shop?domain=CORP",
      {},
    );
    expect(authentication).to.deep.equal({
      type: "ntlm",
      options: { userName: "app", password: "x", domain: "CORP" },
    });
  });

  it("keeps the brackets of an IPv6 address out of the server's name", () => {
    expect(
      ConfigurationOf("sqlserver://app:x@[::1]:1433/shop", {}).server,
    ).to.equal("::1");
  });

  it("is refused for a parameter SQL Server has none of, by its name", () => {
    expect(() =>
      ConfigurationOf("sqlserver://app:x@db/shop?sslmode=require", {}),
    ).to.throw("The URL's parameter 'sslmode' names no setting of SQL Server");
    expect(() =>
      ConfigurationOf("sqlserver://app:x@db/shop?encrypt=yes", {}),
    ).to.throw("encrypt must be true or false, received 'yes'");
  });
});

describe("SetOptions on SQL Server", () => {
  const url = "sqlserver://app:x@db/shop";

  it("refuses a pool option of another engine, naming it and the ones it takes", () => {
    expect(() => SetOptions({ url, pool: { max: 5 } })).to.throw(
      /pool\.max cannot be set on SQL Server, which takes appName, .*connectionLimit/,
    );
  });

  it("refuses a pool of no connection", () => {
    for (const connectionLimit of [0, -1, 1.5, Number.NaN]) {
      expect(
        () => SetOptions({ url, pool: { connectionLimit } }),
        String(connectionLimit),
      ).to.throw("pool.connectionLimit");
    }
  });
});
