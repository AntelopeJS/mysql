import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../statement";
import { OnPostgres, OnSqlite, OnSqlServer } from "./native-sql";
import { AsRead, Run, StoredTable } from "./tables";

interface Document {
  _id: string;
  userId?: string | null;
  score?: number | null;
}

interface Tables {
  rows: Document;
}

const SCHEMA_ID = "null_columns";
const schema = new Schema<Tables>(SCHEMA_ID, {
  rows: { fields: { userId: "string", score: "number" }, indexes: {} },
});
const table = schema.instance("tenant").table("rows");

describe("a declared column stored as NULL", function () {
  this.timeout(30_000);

  beforeEach(async () => {
    await table.delete().run();
  });

  it("reads as null on PostgreSQL and as an absent key on the others, whether null was written or nothing", async () => {
    await table.insert({ _id: "a", userId: null, score: null }).run();
    await table.insert({ _id: "b" }).run();
    for (const _id of ["a", "b"]) {
      expect(await table.get(_id).run()).to.deep.equal(
        AsRead({ _id, _instance: "tenant", userId: null, score: null }, [
          "userId",
          "score",
        ]),
      );
    }
  });

  it("answers the value _extra still holds on PostgreSQL, where the column could not take it", async () => {
    await table.insert({ _id: "c", score: 1 }).run();
    await Run(
      sql`UPDATE ${StoredTable(SCHEMA_ID, "rows")} SET _extra = '{"userId": 7}' WHERE _id = 'c'`,
    );
    const row = { _id: "c", _instance: "tenant", score: 1 };
    expect(await table.get("c").run()).to.deep.equal(
      OnPostgres() ? { ...row, userId: 7 } : row,
    );
  });

  it("wins over a value _extra holds under its name once it has one, in a row and in a document alike", async function () {
    if (OnSqlite() || OnSqlServer()) {
      this.skip();
    }
    await table.insert({ _id: "d", userId: "own", score: 1 }).run();
    await Run(
      sql`UPDATE ${StoredTable(SCHEMA_ID, "rows")} SET _extra = '{"userId": "other"}' WHERE _id = 'd'`,
    );
    const row = { _id: "d", _instance: "tenant", userId: "own", score: 1 };
    expect(await table.get("d").run()).to.deep.equal(row);
    expect(await table.map((held) => ({ held })).run()).to.deep.equal([
      { held: row },
    ]);
  });
});
