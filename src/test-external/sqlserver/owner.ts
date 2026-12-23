import { Connection, Request } from "tedious";

/** The URL of the client database's owner. */
export function OwnerUrl(): string {
  const url = process.env.SQL_TEST_OWNER_URL;
  if (!url) {
    throw new Error("SQL_TEST_OWNER_URL is set by the test setup");
  }
  return url;
}

type Settled = (error?: Error | null) => void;

/** Waits for what `tedious` tells the end of by calling back. */
function Settling(start: (done: Settled) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    start((error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

/** Runs statements as the client's owner does, each a batch of its own. */
export async function RunAsOwner(...statements: string[]): Promise<void> {
  const { hostname, port, pathname, username, password } = new URL(OwnerUrl());
  const owner = new Connection({
    server: hostname,
    authentication: {
      type: "default",
      options: { userName: username, password: decodeURIComponent(password) },
    },
    options: {
      port: Number(port),
      database: pathname.slice(1),
      trustServerCertificate: true,
    },
  });
  await Settling((done) => owner.connect(done));
  try {
    for (const statement of statements) {
      await Settling((done) =>
        owner.execSqlBatch(new Request(statement, (error) => done(error))),
      );
    }
  } finally {
    owner.close();
  }
}

export function Altered(url: string, change: (target: URL) => void): string {
  const target = new URL(url);
  change(target);
  return target.toString();
}
