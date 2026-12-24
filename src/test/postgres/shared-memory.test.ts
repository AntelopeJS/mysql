import { expect } from "chai";
import { DatabaseError } from "pg";
import { Schema } from "@antelopejs/interface-database/schema";

import { AcquireConnection, type HeldConnection, Read } from "../../connection";
import { ident, lit, int, param, type Sql, sql } from "../../statement";
import { WaitForIndexes } from "../../implementations/database/schema";
import { Quoted } from "../native-sql";
import { PhysicalName, Run, StoredTable } from "../tables";

interface Entry {
  _id: string;
  value: number;
}

interface Tables {
  logs: Entry;
  writes: Entry;
}

interface Session {
  pid: string;
  workers: string;
}

const SCHEMA_ID = "shared_memory";
const ROW_COUNT = 300_000;
const SEED_TIMEOUT_MS = 60_000;
const DEFAULT_POOL_SIZE = 10;
const DISK_FULL = "53100";
const OUT_OF_MEMORY = "53200";
const SHARED_MEMORY_SOURCE = "dsm_impl.c";
const SESSION_SQL = sql`SELECT pg_backend_pid() AS pid, current_setting('max_parallel_workers_per_gather') AS workers`;
const FILL_SQL = sql`COPY (SELECT) TO PROGRAM 'dd if=/dev/zero of=/dev/shm/full bs=64k 2>/dev/null; true'`;
const EMPTY_SQL = sql`COPY (SELECT) TO PROGRAM 'rm -f /dev/shm/full'`;

/** Filling the shared memory is for a server the suite started, never for one it was pointed at. */
const OWNS_SERVER =
  !process.env.MYSQL_TEST_URL || Boolean(process.env.SQL_TEST_OWNS_SERVER);

let schema: Schema<Tables>;
let namespace: string;

function InSchema(name: string): Sql {
  return sql`${ident(namespace)}.${ident(name)}`;
}

function CountLogs(): Sql {
  return sql`SELECT count(*) AS count FROM ${StoredTable(SCHEMA_ID, "logs")}`;
}

async function Seed(): Promise<void> {
  namespace = PhysicalName(SCHEMA_ID).namespace ?? "";
  await Run(sql`DROP SCHEMA IF EXISTS ${ident(namespace)} CASCADE`);
  schema = new Schema<Tables>(SCHEMA_ID, {
    logs: { fields: { value: "number" }, indexes: {} },
    writes: { fields: { value: "number" }, indexes: {} },
  });
  await WaitForIndexes(SCHEMA_ID);
  const logs = StoredTable(SCHEMA_ID, "logs");
  const attempts = lit(Quoted(namespace, "attempts"));
  await Run(
    sql`INSERT INTO ${logs} (_id, value) SELECT n::text, n FROM generate_series(1, ${int(ROW_COUNT)}) AS n`,
  );
  await Run(sql`ANALYZE ${logs}`);
  await Run(sql`CREATE SEQUENCE ${InSchema("attempts")}`);
  await Run(sql`CREATE FUNCTION ${InSchema("refuse")}(code text) RETURNS int LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM nextval(${attempts});
      RAISE EXCEPTION 'refused' USING ERRCODE = code;
    END $$`);
  await Run(sql`CREATE FUNCTION ${InSchema("refuse_after_count")}() RETURNS int LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM nextval(${attempts});
      PERFORM count(*) FROM ${logs};
      RAISE EXCEPTION '%', pg_backend_pid();
    END $$`);
  await Run(sql`CREATE FUNCTION ${InSchema("count_first")}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM nextval(${attempts});
      PERFORM count(*) FROM ${logs};
      RETURN NEW;
    END $$`);
  await Run(
    sql`CREATE TRIGGER count_first BEFORE INSERT ON ${StoredTable(SCHEMA_ID, "writes")} FOR EACH ROW EXECUTE FUNCTION ${InSchema("count_first")}()`,
  );
}

async function Refusal(work: Promise<unknown>): Promise<DatabaseError> {
  const outcome: unknown = await work.then(
    () => undefined,
    (err: unknown) => err,
  );
  if (!(outcome instanceof DatabaseError)) {
    throw new Error(`expected a database error, received ${String(outcome)}`);
  }
  return outcome;
}

async function AttemptsOf(work: () => Promise<void>): Promise<number> {
  await Run(sql`ALTER SEQUENCE ${InSchema("attempts")} RESTART`);
  await work();
  const [row] = await Read(
    sql`SELECT nextval(${lit(Quoted(namespace, "attempts"))}) AS next`,
  );
  return Number(row.get("next")) - 1;
}

async function WithOneClient(work: () => Promise<void>): Promise<void> {
  const held: HeldConnection[] = [];
  try {
    while (held.length < DEFAULT_POOL_SIZE - 1) {
      held.push(await AcquireConnection());
    }
    await work();
  } finally {
    for (const connection of held) {
      connection.release();
    }
  }
}

async function CurrentSession(): Promise<Session> {
  const [row] = await Read(SESSION_SQL);
  return { pid: String(row.get("pid")), workers: String(row.get("workers")) };
}

describe("a read PostgreSQL refuses for lack of shared memory", () => {
  before(async function () {
    this.timeout(SEED_TIMEOUT_MS);
    await Seed();
  });

  it("does not resend a read refused for a full disk", async () => {
    const sent = await AttemptsOf(async () => {
      const refusal = await Refusal(
        Read(sql`SELECT ${InSchema("refuse")}(${param(DISK_FULL)})`),
      );
      expect(refusal.code).to.equal(DISK_FULL);
      expect(refusal.message).to.equal("refused");
    });
    expect(sent).to.equal(1);
  });

  it("does not resend a read refused for another lack of resources", async () => {
    const sent = await AttemptsOf(async () => {
      const refusal = await Refusal(
        Read(sql`SELECT ${InSchema("refuse")}(${param(OUT_OF_MEMORY)})`),
      );
      expect(refusal.code).to.equal(OUT_OF_MEMORY);
    });
    expect(sent).to.equal(1);
  });

  describe("while the shared memory is full", () => {
    before(async function () {
      if (!OWNS_SERVER) {
        this.skip();
      }
      await Run(FILL_SQL);
    });

    after(async () => {
      if (OWNS_SERVER) {
        await Run(EMPTY_SQL);
      }
    });

    it("answers the read", async () => {
      const count = await schema.instance().table("logs").count().run();
      expect(count).to.equal(ROW_COUNT);
    });

    it("answers on the pool's only client and leaves it the server's setting", async () => {
      const { workers } = await CurrentSession();
      await WithOneClient(async () => {
        const [row] = await Read(
          sql`SELECT pg_backend_pid() AS pid, (${CountLogs()}) AS count`,
        );
        expect(Number(row.get("count"))).to.equal(ROW_COUNT);
        expect(await CurrentSession()).to.deep.equal({
          pid: String(row.get("pid")),
          workers,
        });
      });
    });

    it("answers the second refusal, and leaves its client the server's setting", async () => {
      const { workers } = await CurrentSession();
      const sent = await AttemptsOf(() =>
        WithOneClient(async () => {
          const refusal = await Refusal(
            Read(sql`SELECT ${InSchema("refuse_after_count")}()`),
          );
          expect(await CurrentSession()).to.deep.equal({
            pid: refusal.message,
            workers,
          });
        }),
      );
      expect(sent).to.equal(2);
    });

    it("answers on a connection already taken, but not inside its transaction", async () => {
      const connection = await AcquireConnection();
      try {
        const [row] = await connection.read(CountLogs());
        expect(Number(row.get("count"))).to.equal(ROW_COUNT);
        await connection.begin("session");
        const refusal = await Refusal(connection.read(CountLogs()));
        expect(refusal.code).to.equal(DISK_FULL);
        expect(refusal.file).to.equal(SHARED_MEMORY_SOURCE);
        await connection.rollback();
      } finally {
        connection.release();
      }
    });

    it("does not resend a write", async () => {
      const sent = await AttemptsOf(async () => {
        const refusal = await Refusal(
          schema
            .instance()
            .table("writes")
            .insert({ _id: "one", value: 1 })
            .run(),
        );
        expect(refusal.code).to.equal(DISK_FULL);
        expect(refusal.file).to.equal(SHARED_MEMORY_SOURCE);
      });
      expect(sent).to.equal(1);
    });
  });
});
