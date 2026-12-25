import { expect } from "chai";
import { parse } from "pg-connection-string";

import {
  GetOptions,
  type InstanceDatabasesOptions,
  type Options,
} from "../../config";
import { ConfigurationOf } from "../../dialect/sqlserver/options";
import { WithOptions } from "./spec-fixture";

const URL = "postgres://dms:x@db/template";
const TENANTS: InstanceDatabasesOptions = {
  database: "tenant-{instance}",
  list: { query: "SELECT id FROM tenants" },
};

function Resolved(instanceDatabases: InstanceDatabasesOptions, url = URL) {
  return WithOptions(
    { mode: "external", url, instanceDatabases },
    () => GetOptions().instanceDatabases,
  );
}

/** What the settings are refused with. */
function Refusal(options: Options): string {
  try {
    return WithOptions(options, () => "accepted");
  } catch (err) {
    return String(err);
  }
}

describe("instanceDatabases", () => {
  it("keeps ten pools for a minute where the project says nothing of them", () => {
    expect(Resolved(TENANTS)).to.include({
      maxOpenPools: 10,
      poolIdleMs: 60_000,
    });
  });

  it("takes the database of the url for the default instance where a schema id names a database", () => {
    const mysql = Resolved(TENANTS, "mysql://dms:x@db/tenant%20template");
    expect(mysql?.defaultDatabase).to.equal("tenant template");
    expect(
      Refusal({
        mode: "external",
        url: "mysql://dms:x@db",
        instanceDatabases: TENANTS,
      }),
    ).to.match(/needs config\.url to name a database/);
  });

  it("is refused on an instance that owns its tables", () => {
    expect(Refusal({ url: URL, instanceDatabases: TENANTS })).to.match(
      /instanceDatabases cannot be set with mode "owned"/,
    );
  });

  it("is refused on SQLite, by the name of the engine", () => {
    expect(
      Refusal({
        mode: "external",
        url: "sqlite:./tenants.db",
        instanceDatabases: TENANTS,
      }),
    ).to.match(/instanceDatabases cannot be set on SQLite/);
  });

  it("is refused where every instance would read one database, or where nothing lists the instances", () => {
    expect(
      Refusal({
        mode: "external",
        url: URL,
        instanceDatabases: { ...TENANTS, database: "tenants" },
      }),
    ).to.match(
      /instanceDatabases\.database must be a database name holding \{instance\}, received "tenants"/,
    );
    expect(
      Refusal({
        mode: "external",
        url: URL,
        instanceDatabases: { ...TENANTS, list: { query: " " } },
      }),
    ).to.match(
      /instanceDatabases\.list\.query must be a statement answering one instance id a row/,
    );
  });

  it("refuses no pool at all, and a time no timer of Node.js counts to", () => {
    expect(
      Refusal({
        mode: "external",
        url: URL,
        instanceDatabases: { ...TENANTS, maxOpenPools: 0 },
      }),
    ).to.match(/instanceDatabases\.maxOpenPools/);
    expect(
      Refusal({
        mode: "external",
        url: URL,
        instanceDatabases: { ...TENANTS, poolIdleMs: 2 ** 31 },
      }),
    ).to.match(/instanceDatabases\.poolIdleMs/);
  });
});

/** The options that reach another database of the server of a URL. */
function OptionsAt(url: string, database: string) {
  return WithOptions({ mode: "external", url }, () => {
    const options = GetOptions();
    const { databases } = options.family;
    if (databases?.kind !== "apart") {
      throw new Error(
        "the family of the URL opens no other database by its URL",
      );
    }
    return databases.at(options, database);
  });
}

describe("the URL of an instance's database", () => {
  const POSTGRES = "postgres://dms:x@db:5433/template?application_name=dms";
  const SOCKET = "socket:/var/run/postgresql?db=template";
  const SQLSERVER = "sqlserver://dms:x@db/template";

  it("names the database whatever characters it holds", () => {
    for (const name of [
      "tenant acme",
      "10% $& off",
      "a/b",
      "a\\b",
      "/a",
      "a..b",
      "%2e%2e",
      "é",
    ]) {
      expect(parse(OptionsAt(POSTGRES, name).url).database).to.equal(name);
      expect(
        ConfigurationOf(OptionsAt(SQLSERVER, name).url, {}).options.database,
      ).to.equal(name);
    }
    for (const name of ["a/../b", "..", "a?b#c"]) {
      expect(parse(OptionsAt(SOCKET, name).url).database).to.equal(name);
    }
    for (const name of ["a/../b", "a?b#c"]) {
      expect(
        ConfigurationOf(OptionsAt(SQLSERVER, name).url, {}).options.database,
      ).to.equal(name);
    }
  });

  it("refuses a name that the URL would hold as another one", () => {
    for (const name of ["a/../b", "a/./b", "a/..", ".", "..", "a?b", "a#b"]) {
      expect(() => OptionsAt(POSTGRES, name), name).to.throw(
        `'${name}' cannot be the database of a connection URL`,
      );
    }
    for (const name of [".", ".."]) {
      expect(() => OptionsAt(SQLSERVER, name), name).to.throw(
        `'${name}' cannot be the database of a connection URL`,
      );
    }
  });
});
