import { createConnection, type RowDataPacket } from "mysql2/promise";

/** The engine of the server under test. */
export type Engine = "mariadb" | "mysql" | "postgres" | "sqlite" | "sqlserver";

const MARIADB = /mariadb/iu;

/** The server `MYSQL_TEST_URL` names, or else the image the run starts, which is MySQL 8.4 when unset. */
const { MYSQL_TEST_URL: url, MYSQL_TEST_IMAGE: image = "" } = process.env;

export const ON_POSTGRES = (url ?? image).startsWith("postgres");
const ON_SQLITE = (url ?? image).startsWith("sqlite");
const ON_SQL_SERVER = /^sqlserver:|\/mssql\//u.test(url ?? image);

/** The engine under test: what the scheme or the image names, or a `mysql:` server's own version. */
export async function EngineOf(): Promise<Engine> {
  if (ON_POSTGRES) {
    return "postgres";
  }
  if (ON_SQLITE) {
    return "sqlite";
  }
  if (ON_SQL_SERVER) {
    return "sqlserver";
  }
  if (!url) {
    return MARIADB.test(image) ? "mariadb" : "mysql";
  }
  const connection = await createConnection(url);
  try {
    const [rows] = await connection.query<RowDataPacket[]>("SELECT VERSION() AS version");
    return MARIADB.test(String(rows[0]?.version)) ? "mariadb" : "mysql";
  } finally {
    await connection.end();
  }
}
