import { expect } from "chai";
import { IsDuplicateKeyError } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions, type Options } from "../../config";
import { Read } from "../../connection";
import { sql } from "../../statement";
import { PoolOf } from "../native-sql";
import { Reconnect } from "../tables";

const SEND = { _id: "send" };

async function PooledSessionPid(): Promise<number> {
  const [row] = await Read(sql`SELECT pg_backend_pid() AS pid`);
  return Number(row.get("pid"));
}

describe("an insert PostgreSQL refuses", () => {
  let restore: Options;

  before(async () => {
    restore = GetOptions();
    await Reconnect({ ...restore, pool: PoolOf(1) });
  });

  after(() => Reconnect(restore));

  it("opens no new session", async () => {
    const schema = new Schema<{ sends: { _id: string } }>("refused_insert", {
      sends: { fields: {}, indexes: {} },
    });
    await schema.createInstance("one").run();
    const sends = schema.instance("one").table("sends");
    await sends.insert(SEND).run();
    const session = await PooledSessionPid();

    const refusal = await sends
      .insert(SEND)
      .run()
      .then(
        () => undefined,
        (err: unknown) => err,
      );

    expect(IsDuplicateKeyError(refusal), String(refusal)).to.equal(true);
    expect(await PooledSessionPid()).to.equal(session);
  });
});
