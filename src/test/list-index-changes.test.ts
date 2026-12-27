import { expect } from "chai";
import { IsDuplicateKeyError } from "@antelopejs/interface-database";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { GetOptions } from "../config";
import { Schemas, WaitForIndexes } from "../implementations/database/schema";
import { ident, sql } from "../statement";
import { OnMysql } from "./native-sql";
import { Reconnect, Run, StoredTable } from "./tables";

interface Item {
  _id: string;
  tags?: string[];
  rank?: number | string;
  label?: string;
  café?: string;
}

const LIST: SchemaDefinition = {
  items: { fields: { tags: "string[]" }, indexes: { tags: { multi: true } } },
};

let made = 0;

/** A schema of its own whose table holds `rows`, then declared again as `next`. */
async function Declared(
  first: SchemaDefinition,
  rows: Item[],
  next: SchemaDefinition,
) {
  made += 1;
  const id = `list_index_${made}`;
  await Run(sql`DROP TABLE IF EXISTS ${StoredTable(id)}`);
  const schema = new Schema<{ items: Item }>(id, first);
  await WaitForIndexes(id);
  await schema.instance().table("items").insert(rows).run();
  await Schemas.register(id, next);
  await WaitForIndexes(id);
  return schema;
}

async function IsTaken(write: () => PromiseLike<object>): Promise<boolean> {
  try {
    await write();
    return false;
  } catch (error) {
    return IsDuplicateKeyError(error);
  }
}

describe("a table whose index or field changes", function () {
  this.timeout(60_000);
  const options = { ...GetOptions() };

  after(() => Reconnect(options));

  it("takes writes under a unique index declared in place of a list's", async () => {
    await Reconnect({ ...options, migrations: "safe" });
    const schema = await Declared(LIST, [{ _id: "a", tags: ["x"] }], {
      items: {
        fields: { tags: "string[]" },
        indexes: { tags: { unique: true } },
      },
    });
    const items = schema.instance().table("items");
    await items.insert({ _id: "b", tags: ["y"] }).run();
    expect(
      await IsTaken(() => items.insert({ _id: "c", tags: ["y"] }).run()),
    ).to.equal(true);
  });
});
