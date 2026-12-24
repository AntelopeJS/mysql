import { expect } from "chai";

import {
  GetOptions,
  type InstanceDatabasesOptions,
  type Options,
} from "../../config";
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
