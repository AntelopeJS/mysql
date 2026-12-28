import { expect } from "chai";

import { DescribeConnectFailure } from "../../dialect/mysql/driver/connect-failure";
import { DescribeConnectFailure as DescribePostgresFailure } from "../../dialect/postgres/connect-failure";

const URL = "mysql://reader:secret@client-db:6543/erp";
const URL_WITHOUT_PORT = "mysql://reader:secret@client-db/erp";

function Coded(code: string, message = "driver message"): Error {
  return Object.assign(new Error(message), { code });
}

describe("a failed first connection to MySQL or MariaDB", () => {
  const CASES = [
    {
      code: "ER_ACCESS_DENIED_ERROR",
      expected: "wrong user or password (ER_ACCESS_DENIED_ERROR)",
    },
    {
      code: "ER_BAD_DB_ERROR",
      expected: "the database does not exist (ER_BAD_DB_ERROR)",
    },
    {
      code: "ER_DBACCESS_DENIED_ERROR",
      expected:
        "the user may not use the database, or it does not exist (ER_DBACCESS_DENIED_ERROR)",
    },
    {
      code: "ER_SECURE_TRANSPORT_REQUIRED",
      expected: "the server requires SSL (ER_SECURE_TRANSPORT_REQUIRED)",
    },
    {
      code: "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED",
      expected:
        "the server encrypts the password with its RSA public key, which the driver does not fetch over a connection without TLS; set ssl, serverPublicKey with the server's public key in PEM, or allowPublicKeyRetrieval=true, in the url's query or in pool (PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED)",
    },
    {
      code: "ECONNREFUSED",
      expected: "the server is not answering at client-db:6543 (ECONNREFUSED)",
    },
    {
      code: "ENOTFOUND",
      expected: "the server is not answering at client-db:6543 (ENOTFOUND)",
    },
    {
      code: "ETIMEDOUT",
      expected: "the server is not answering at client-db:6543 (ETIMEDOUT)",
    },
  ];

  for (const { code, expected } of CASES) {
    it(`words ${code} as one sentence and keeps the code`, () => {
      expect(DescribeConnectFailure(Coded(code), URL)).to.equal(expected);
    });
  }

  it("names the default port when the URL has none", () => {
    expect(
      DescribeConnectFailure(Coded("ECONNREFUSED"), URL_WITHOUT_PORT),
    ).to.equal("the server is not answering at client-db:3306 (ECONNREFUSED)");
  });

  it("keeps an unmapped code with the driver's message", () => {
    expect(
      DescribeConnectFailure(
        Coded("ER_CON_COUNT_ERROR", "Too many connections"),
        URL,
      ),
    ).to.equal("Too many connections (ER_CON_COUNT_ERROR)");
  });

  it("keeps the message of an error without a code", () => {
    expect(DescribeConnectFailure(new Error("socket hang up"), URL)).to.equal(
      "socket hang up",
    );
  });
});

describe("a failed first connection to PostgreSQL", () => {
  const POSTGRES_URL = "postgres://reader:secret@client-db/erp";
  const CASES = [
    { failure: Coded("28P01"), expected: "wrong user or password (28P01)" },
    {
      failure: Coded("3D000"),
      expected: "the database does not exist (3D000)",
    },
    {
      failure: Coded("ECONNREFUSED"),
      expected: "the server is not answering at client-db:5432 (ECONNREFUSED)",
    },
    {
      failure: Coded(
        "28000",
        'no pg_hba.conf entry for host "10.0.0.2", user "reader", database "erp", no encryption',
      ),
      expected:
        'no pg_hba.conf entry for host "10.0.0.2", user "reader", database "erp", no encryption: the server may require SSL (28000)',
    },
    {
      failure: Coded("28000", 'role "reader" is not permitted to log in'),
      expected: 'role "reader" is not permitted to log in (28000)',
    },
    {
      failure: Coded("53300", "too many connections"),
      expected: "too many connections (53300)",
    },
    { failure: new Error("socket hang up"), expected: "socket hang up" },
  ];

  for (const { failure, expected } of CASES) {
    it(`reads "${expected}"`, () => {
      expect(DescribePostgresFailure(failure, POSTGRES_URL)).to.equal(expected);
    });
  }
});
