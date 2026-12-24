import { expect } from "chai";

import { type CatalogOptions, GetOptions } from "../config";
import { Connect, Read } from "../connection";
import { Logger } from "../logger";
import { sql } from "../statement";
import { OnSqlite, PerFamily } from "../test/native-sql";
import { Info } from "../implementations/catalog";

const EXTERNAL = "external";
const WRONG_PASSWORD = "not-the-password";
const CLOSED_PORT = "1";
const NO_DATABASE = "antelopejs_missing";

/** What each engine's refusals read as, once worded for the person who configured the URL. */
const REASONS = {
  mysql: {
    family: "MySQL or MariaDB",
    dialect: "mariadb",
    engine: "MariaDB",
    password: "wrong user or password (ER_ACCESS_DENIED_ERROR)",
    database:
      "the user may not use the database, or it does not exist (ER_DBACCESS_DENIED_ERROR)",
    refused: "Access denied",
  },
  postgres: {
    family: "PostgreSQL",
    dialect: "postgres",
    engine: "PostgreSQL",
    password: "wrong user or password (28P01)",
    database: "the database does not exist (3D000)",
    refused: "password authentication failed",
  },
  sqlserver: {
    family: "SQL Server",
    dialect: "sqlserver",
    engine: "SQL Server",
    password: "wrong user or password (ELOGIN)",
    database:
      "the database does not exist, or the user may not connect to it (ELOGIN)",
    refused: "Login failed",
  },
} as const;

type Reason = (typeof REASONS)[keyof typeof REASONS];

interface Restorable {
  url: string;
  catalog: CatalogOptions;
}

async function Refusal<T>(work: () => PromiseLike<T>): Promise<string> {
  try {
    await work();
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return err.message;
  }
  throw new Error("the call was expected to be refused");
}

async function CaptureWarnings(
  work: () => PromiseLike<void>,
): Promise<string[]> {
  const warnings: string[] = [];
  const original = Logger.Warn.bind(Logger);
  Logger.Warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    await work();
  } finally {
    Logger.Warn = original;
  }
  return warnings;
}

function Altered(url: string, change: (target: URL) => void): string {
  const target = new URL(url);
  change(target);
  return target.toString();
}

describe("an external instance whose first connection fails", function () {
  this.timeout(30_000);
  let original: Restorable;
  let reasons: Reason = REASONS.mysql;

  before(function () {
    if (OnSqlite()) {
      this.skip();
    }
    reasons = PerFamily<Reason>({ ...REASONS, sqlite: REASONS.mysql });
    const { url, catalog } = GetOptions();
    original = { url, catalog };
  });

  after(async () => {
    if (!OnSqlite()) {
      await Connect({ mode: EXTERNAL, ...original });
    }
  });

  function ConnectTo(url: string, catalog: CatalogOptions) {
    return Connect({ mode: EXTERNAL, url, catalog });
  }

  function WithWrongPassword() {
    return Altered(original.url, (target) => {
      target.password = WRONG_PASSWORD;
    });
  }

  describe("with the catalog enabled", () => {
    const ENABLED = { enabled: true };

    it("starts with a wrong password, and Info() and a query refuse with the reason", async () => {
      await ConnectTo(WithWrongPassword(), ENABLED);
      const expected = `not connected: ${reasons.password}`;
      expect(await Refusal(() => Info())).to.contain(expected);
      expect(await Refusal(() => Read(sql`SELECT 1`))).to.contain(expected);
    });

    it("names every engine of the URL's scheme while the dialect is left to detection", async () => {
      const warnings = await CaptureWarnings(() =>
        ConnectTo(WithWrongPassword(), ENABLED),
      );
      expect(
        warnings[0].startsWith(`could not connect to ${reasons.family}; `),
      ).to.equal(true);
      expect(
        (await Refusal(() => Info())).startsWith(
          `${reasons.family} adapter is not connected: `,
        ),
      ).to.equal(true);
    });

    it("names the configured dialect's engine", async () => {
      const warnings = await CaptureWarnings(() =>
        Connect({
          mode: EXTERNAL,
          url: WithWrongPassword(),
          catalog: ENABLED,
          dialect: reasons.dialect,
        }),
      );
      expect(
        warnings[0].startsWith(`could not connect to ${reasons.engine}; `),
      ).to.equal(true);
      expect(
        (await Refusal(() => Info())).startsWith(
          `${reasons.engine} adapter is not connected: `,
        ),
      ).to.equal(true);
    });

    it("starts with a port nobody answers on, naming the host and port", async () => {
      const url = Altered(original.url, (target) => {
        target.port = CLOSED_PORT;
      });
      await ConnectTo(url, ENABLED);
      const { hostname } = new URL(url);
      expect(await Refusal(() => Info())).to.contain(
        `not connected: the server is not answering at ${hostname}:${CLOSED_PORT} (ECONNREFUSED)`,
      );
    });

    it("starts with a database that does not exist, as the engine words it to the account", async () => {
      const url = Altered(original.url, (target) => {
        target.pathname = `/${NO_DATABASE}`;
      });
      await ConnectTo(url, ENABLED);
      expect(await Refusal(() => Info())).to.contain(
        `not connected: ${reasons.database}`,
      );
    });

    it("connects again on the next construct once the URL is right", async () => {
      await ConnectTo(WithWrongPassword(), ENABLED);
      await ConnectTo(original.url, ENABLED);
      const [row] = await Read(sql`SELECT 1 AS one`);
      expect(Number(row.get("one"))).to.equal(1);
    });
  });

  it("refuses to start with the catalog disabled", async () => {
    const message = await Refusal(() =>
      ConnectTo(WithWrongPassword(), { enabled: false }),
    );
    expect(message).to.contain(reasons.refused);
  });

  it("refuses to start outside development when the catalog is left to follow it", async () => {
    const message = await Refusal(() => ConnectTo(WithWrongPassword(), {}));
    expect(message).to.contain(reasons.refused);
  });
});
