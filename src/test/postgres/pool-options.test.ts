import { expect } from "chai";
import type { ClientBase } from "pg";

import { GetOptions, type Options } from "../../config";
import { Read } from "../../connection";
import { sql } from "../../statement";
import { Reconnect } from "../tables";

const APPLICATION = "ajs-pool-options";

describe("the options of a PostgreSQL pool", () => {
  let restore: Options;

  before(() => {
    restore = GetOptions();
  });

  after(() => Reconnect(restore));

  it("runs the project's onConnect, and keeps the session pin whatever it sets", async () => {
    await Reconnect({
      ...restore,
      pool: {
        ...restore.pool,
        onConnect: (client: ClientBase) =>
          client.query(
            `SET application_name = '${APPLICATION}'; SET TIME ZONE 'Asia/Tokyo'`,
          ),
      },
    });
    const [session] = await Read(
      sql`SELECT current_setting('application_name') AS application, current_setting('TimeZone') AS zone`,
    );
    expect(Object.fromEntries(session.entries())).to.deep.equal({
      application: APPLICATION,
      zone: "UTC",
    });
  });
});
