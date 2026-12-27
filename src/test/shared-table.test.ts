import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { Read } from "../connection";
import { Schemas, WaitForIndexes } from "../implementations/database/schema";
import { ident, lit, param, sql } from "../statement";
import { OnSqlite, OnSqlServer } from "./native-sql";
import { PhysicalTable, Run, StoredTable } from "./tables";

const FIELDS = { fields: { a: "string" }, indexes: {} } as const;
const INSTANCE = "i";

interface Row {
  _id: string;
  a?: string;
}

/** Two schemas whose ids and table ids join to one text, or to two that differ in case. */
const PAIRS = [
  { first: ["sep", "y__z"], second: ["sep__y", "z"] },
  { first: ["Cased", "items"], second: ["cased", "items"] },
] as const;

function Opened([schemaId, tableId]: readonly [string, string]) {
  const schema = new Schema<Record<string, Row>>(schemaId, {
    [tableId]: FIELDS,
  });
  return {
    schema,
    table: schema.instance(INSTANCE).table(tableId),
    ready: () => WaitForIndexes(schemaId),
  };
}

/** The message some work is refused with, or nothing where it is done. */
async function Refusal<T>(work: () => Promise<T>): Promise<string | undefined> {
  try {
    await work();
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Takes from a table what says whose it is, as a release that did not say so left it. */
function Disown(table: string): Promise<void> {
  return Run(
    OnSqlite()
      ? sql`DELETE FROM ${ident("__antelope_marks")} WHERE table_name = ${param(table)}`
      : sql`DECLARE @schema sysname = SCHEMA_NAME(); EXEC sys.sp_dropextendedproperty @name = N'antelopejs', @level0type = N'SCHEMA', @level0name = @schema, @level1type = N'TABLE', @level1name = ${lit(table)}`,
  );
}

describe("two schemas whose tables would have one name", function () {
  this.timeout(60_000);

  after(() => {
    for (const { first, second } of PAIRS) {
      Schemas.unregister(first[0]);
      Schemas.unregister(second[0]);
    }
  });

  for (const { first, second } of PAIRS) {
    it(`keeps the rows of '${first.join(".")}' from '${second.join(".")}'`, async () => {
      const one = Opened(first);
      await one.ready();
      await one.schema.createInstance(INSTANCE).run();
      await one.table.insert({ _id: "1", a: "first" }).run();

      const two = Opened(second);
      const refused = await Refusal(two.ready);
      if (refused === undefined) {
        expect(await two.table.run()).to.deep.equal([]);
        await two.schema.destroyInstance(INSTANCE).run();
      } else {
        expect(refused).to.contain(`'${first.join(".")}'`);
        expect(await Refusal(() => two.table.run())).to.equal(refused);
        expect(
          await Refusal(() => two.schema.destroyInstance(INSTANCE).run()),
        ).to.equal(refused);
      }
      expect(await one.table.run()).to.deep.equal([
        { _id: "1", _instance: INSTANCE, a: "first" },
      ]);
    });
  }
});

describe("a table two schemas already share", function () {
  this.timeout(60_000);
  const first = ["both", "y__z"] as const;
  const second = ["both__y", "z"] as const;

  before(function () {
    if (!OnSqlite() && !OnSqlServer()) {
      this.skip();
    }
  });

  after(() => {
    Schemas.unregister(first[0]);
    Schemas.unregister(second[0]);
  });

  it("goes with every row to the schema that registers first, and the other is refused from then on", async () => {
    const written = Opened(first);
    await written.ready();
    await written.table
      .insert([
        { _id: "1", a: "first" },
        { _id: "2", a: "second" },
      ])
      .run();
    await Disown(PhysicalTable(...first));
    Schemas.unregister(first[0]);

    const kept = Opened(second);
    await kept.ready();
    for (let start = 0; start < 2; start += 1) {
      expect(await Refusal(Opened(first).ready)).to.contain(
        `'${second.join(".")}'`,
      );
    }
    expect(await kept.table.orderBy("_id").run()).to.deep.equal([
      { _id: "1", _instance: INSTANCE, a: "first" },
      { _id: "2", _instance: INSTANCE, a: "second" },
    ]);
    const [stored] = await Read(
      sql`SELECT COUNT(*) AS n FROM ${StoredTable(...first)}`,
    );
    expect(Number(stored.get("n"))).to.equal(2);
  });
});
