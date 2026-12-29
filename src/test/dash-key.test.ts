import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetDialect, Write } from "../connection";
import { ident, param, sql } from "../statement";
import { WaitForIndexes } from "../implementations/database/schema";
import { StoredTable } from "./tables";

const SCHEMA_ID = "dash_key";
const INSTANCE = "one";

/**
 * Keys no quoted step of a MariaDB path starts: three that an unquoted step spells, and three that
 * hold a character only a quoted one can.
 */
const KEYS = ["-a", "-", "-1 é", "-a.b", '-"q', "-\n"];
const INDEXED = "-a";

interface Row {
  _id: string;
  name: string;
  held: Record<string, string | number>;
}

/** A row and the keys a test gives it. */
type Doc = Row & Partial<Record<string, Row["held"] | string>>;

const schema = new Schema<{ items: Doc; keyed: Doc }>(SCHEMA_ID, {
  items: { fields: {}, indexes: {} },
  keyed: { fields: {}, indexes: { dash: { fields: [INDEXED] } } },
});
const Items = () => schema.instance(INSTANCE).table("items");

describe("a key that starts with a dash", function () {
  this.timeout(60_000);

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await WaitForIndexes(SCHEMA_ID);
  });

  beforeEach(async () => {
    await Items().delete().run();
    await Items()
      .insert(
        KEYS.map((key) => ({
          _id: key,
          name: key,
          [key]: "own",
          held: { [key]: "in", other: 1 },
        })),
      )
      .run();
  });

  after(() => schema.destroyInstance(INSTANCE).run());

  for (const key of KEYS) {
    const shown = JSON.stringify(key);
    const Own = () => Items().filter((row) => row.key("_id").eq(key));

    it(`reads, tests and computes ${shown}`, async () => {
      const read = await Own()
        .map((row) => ({
          own: row.key(key),
          nested: row.key("held").key(key),
          computed: row.key(row.key("name").cast<"name">()),
        }))
        .run();
      expect(read).to.deep.equal([
        { own: "own", nested: "in", computed: "own" },
      ]);
      const holders = await Items()
        .filter((row) => row.hasfields(key))
        .run();
      expect(holders.map(({ _id }) => _id)).to.deep.equal([key]);
    });

    it(`keeps ${shown} through a merge, and drops it alone in a without`, async () => {
      const read = await Own()
        .map((row) => ({
          kept: row.key("held").merge({ more: 2 }),
          over: row.key("held").merge({ [key]: "new" }),
        }))
        .run();
      expect(read).to.deep.equal([
        {
          kept: { [key]: "in", other: 1, more: 2 },
          over: { [key]: "new", other: 1 },
        },
      ]);
      const without = await Own()
        .map((row) => ({ [key]: row.key(key), rest: 1 }))
        .without(key)
        .run();
      expect(without).to.deep.equal([{ rest: 1 }]);
    });

    it(`updates ${shown}, adds it, and reads both`, async () => {
      await Items().insert({ _id: "bare", name: "bare", held: {} }).run();
      await Items()
        .update({ [key]: "set" })
        .run();
      await Items()
        .get("bare")
        .update({ [key]: "again" })
        .run();
      expect((await Items().get(key).run())?.[key]).to.equal("set");
      expect(await Items().get("bare").run()).to.include({ [key]: "again" });
      const found = await Items()
        .filter((row) => row.key(key).eq("again"))
        .run();
      expect(found.map(({ _id }) => _id)).to.deep.equal(["bare"]);
    });
  }

  it("is found by an index over it", async () => {
    const keyed = schema.instance(INSTANCE).table("keyed");
    await keyed
      .insert([
        { _id: "1", name: INDEXED, held: {}, [INDEXED]: "own" },
        { _id: "2", name: "none", held: {} },
      ])
      .run();
    const rows = await keyed.getAll("own", "dash").run();
    expect(rows.map(({ _id }) => _id)).to.deep.equal(["1"]);
  });

  it("reads on MariaDB as the key it spells where the document escapes it", async function () {
    if (GetDialect().id !== "mariadb") {
      this.skip();
    }
    await Write(
      sql`UPDATE ${StoredTable(SCHEMA_ID, "items")} SET ${ident("_extra")} = ${param(String.raw`{"-é": "x", "\u002da": "y"}`)} WHERE ${ident("_id")} = ${param(INDEXED)}`,
    );
    const read = await Items()
      .filter((row) => row.key("_id").eq(INDEXED))
      .map((row) => ({ accent: row.key("-é"), dash: row.key("-a") }))
      .run();
    expect(read).to.deep.equal([{ accent: "x", dash: "y" }]);
  });
});
