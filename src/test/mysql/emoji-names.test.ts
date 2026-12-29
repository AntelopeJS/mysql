import { expect } from "chai";
import { IsDuplicateKeyError } from "@antelopejs/interface-database";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { WaitForSchemaReady } from "../../implementations/database/schema";

const SCHEMA_ID = "emoji_🧪";
const TABLE_ID = "mood_📋";
const OTHER_TABLE_ID = "mood_📌";
const FIELD = "mood_😀";
const OTHER_FIELD = "mood_🚀";

interface Row {
  _id: string;
  [FIELD]: string;
  [OTHER_FIELD]: number;
}

const TABLE: SchemaDefinition[string] = {
  fields: { [FIELD]: "string", [OTHER_FIELD]: "number" },
  indexes: {
    "by_😀": { fields: [FIELD], unique: true },
    "by_🚀": { fields: [OTHER_FIELD], unique: true },
  },
};

async function Registered() {
  const schema = new Schema<Record<string, Row>>(SCHEMA_ID, {
    [TABLE_ID]: TABLE,
    [OTHER_TABLE_ID]: TABLE,
  });
  await WaitForSchemaReady(SCHEMA_ID);
  return schema;
}

const FIRST: Row = { _id: "1", [FIELD]: "glad", [OTHER_FIELD]: 1 };
const SECOND: Row = { _id: "2", [FIELD]: "sad", [OTHER_FIELD]: 2 };

describe("names that hold an emoji", function () {
  this.timeout(60_000);
  let schema: Awaited<ReturnType<typeof Registered>>;
  const items = (table = TABLE_ID) => schema.instance("one").table(table);

  before(async () => {
    schema = await Registered();
    await schema.createInstance("one").run();
    await items().insert([FIRST, SECOND]).run();
  });

  after(() => schema.destroyInstance("one").run());

  it("keep the rows of two tables and the values of two fields apart", async () => {
    await items(OTHER_TABLE_ID).insert(FIRST).run();
    const rows = await items().orderBy(OTHER_FIELD).run();
    expect(rows).to.deep.equal([
      { ...FIRST, _instance: "one" },
      { ...SECOND, _instance: "one" },
    ]);
    const found = await items()
      .getAll("sad", "by_😀")
      .map((row) => ({ rank: row.key(OTHER_FIELD) }))
      .run();
    expect(found).to.deep.equal([{ rank: 2 }]);
  });

  it("name a unique index the server enforces", async () => {
    for (const taken of [
      { ...FIRST, [OTHER_FIELD]: 3 },
      { ...FIRST, [FIELD]: "calm" },
    ]) {
      const error = await items()
        .insert({ ...taken, _id: "3" })
        .run()
        .then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
      expect(IsDuplicateKeyError(error), String(error)).to.equal(true);
    }
  });

  it("reach the same table once registered again", async () => {
    schema = await Registered();
    expect(await items().count().run()).to.equal(2);
  });
});
