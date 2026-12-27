import { expect } from "chai";
import { IsDuplicateKeyError } from "@antelopejs/interface-database";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

interface Account {
  _id?: string;
  email: string;
  team: string;
  seat: number;
}

interface Tables {
  accounts: Account;
}

const DEFINITION: SchemaDefinition = {
  accounts: {
    fields: { email: "string", team: "string", seat: "number" },
    indexes: {
      email: { unique: true, crossInstance: true },
      teamSeat: { fields: ["team", "seat"], unique: true },
      team: {},
    },
  },
};

const ALPHA = "alpha";
const BETA = "beta";

const schema = new Schema<Tables>("duplicate_keys", DEFINITION);

function Accounts(schema: Schema<Tables>, instance: string = ALPHA) {
  return schema.instance(instance).table("accounts");
}

function Row(id: string, email: string, seat: number): Account {
  return { _id: id, email, team: "core", seat };
}

/** The error a write was refused with, failing the test when it was not refused. */
async function Refusal(write: PromiseLike<unknown>): Promise<Error> {
  try {
    await write;
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return err;
  }
  return expect.fail("the write should have been refused");
}

async function expectDuplicate(
  write: PromiseLike<unknown>,
  index: string,
  fields: string[],
): Promise<void> {
  const err = await Refusal(write);
  expect(IsDuplicateKeyError(err), String(err)).to.equal(true);
  if (!IsDuplicateKeyError(err)) throw err;
  expect(err.index).to.equal(index);
  expect(err.fields).to.deep.equal(fields);
}

describe("duplicate keys", function () {
  this.timeout(30_000);
  before(async () => {
    await schema.createInstance(ALPHA).run();
    await schema.createInstance(BETA).run();
  });

  beforeEach(async () => {
    await Accounts(schema, ALPHA).delete().run();
    await Accounts(schema, BETA).delete().run();
  });

  it("refuses a second row with the same _id as a duplicate of _id", async () => {
    await Accounts(schema)
      .insert(Row("a", "a@x", 1))
      .run();
    await expectDuplicate(
      Accounts(schema)
        .insert(Row("a", "other@x", 2))
        .run(),
      "_id",
      ["_id"],
    );
  });

  it("upserts on _id under a conflict mode instead of refusing", async () => {
    await Accounts(schema)
      .insert(Row("a", "a@x", 1))
      .run();
    await Accounts(schema)
      .insert(Row("a", "b@x", 2), { conflict: "update" })
      .run();
    const row = await Accounts(schema).get("a").run();
    expect(row?.email).to.equal("b@x");
  });

  it("refuses an insert that clashes on a unique secondary index, conflict mode or not", async () => {
    await Accounts(schema)
      .insert(Row("a", "a@x", 1))
      .run();
    await expectDuplicate(
      Accounts(schema)
        .insert(Row("b", "a@x", 2))
        .run(),
      "email",
      ["email"],
    );
    await expectDuplicate(
      Accounts(schema)
        .insert(Row("b", "a@x", 2), { conflict: "update" })
        .run(),
      "email",
      ["email"],
    );
    expect(await Accounts(schema).count().run()).to.equal(1);
  });

  it("refuses an update and a replace that clash on a unique index", async () => {
    await Accounts(schema)
      .insert([Row("a", "a@x", 1), Row("b", "b@x", 2)])
      .run();
    await expectDuplicate(
      Accounts(schema).get("b").update({ email: "a@x" }).run(),
      "email",
      ["email"],
    );
    await expectDuplicate(
      Accounts(schema)
        .get("b")
        .replace(Row("b", "b@x", 1))
        .run(),
      "teamSeat",
      ["team", "seat"],
    );
    const row = await Accounts(schema).get("b").run();
    expect(row).to.include({ email: "b@x", seat: 2 });
  });

  it("refuses a compound key only when every field matches", async () => {
    await Accounts(schema)
      .insert(Row("a", "a@x", 1))
      .run();
    await Accounts(schema)
      .insert(Row("b", "b@x", 2))
      .run();
    await Accounts(schema)
      .insert({
        _id: "c",
        email: "c@x",
        team: "ops",
        seat: 1,
      })
      .run();
    await expectDuplicate(
      Accounts(schema)
        .insert(Row("d", "d@x", 1))
        .run(),
      "teamSeat",
      ["team", "seat"],
    );
  });

  it("accepts the same key in two instances, crossInstance included", async () => {
    await Accounts(schema, ALPHA)
      .insert(Row("a", "a@x", 1))
      .run();
    await Accounts(schema, BETA)
      .insert(Row("a", "a@x", 1))
      .run();
    expect(await Accounts(schema, BETA).count().run()).to.equal(1);
  });
});

describe("a duplicate key whose value reads like an error", function () {
  this.timeout(30_000);
  before(() => schema.createInstance(ALPHA).run());
  beforeEach(() => Accounts(schema).delete().run());

  it("names the index where the refused value spells the server's own words", async () => {
    const email = "it's for key 'x'";
    await Accounts(schema)
      .insert(Row("a", email, 1))
      .run();
    await expectDuplicate(
      Accounts(schema)
        .insert(Row("b", email, 2))
        .run(),
      "email",
      ["email"],
    );
    await expectDuplicate(
      Accounts(schema)
        .insert([Row(email, "b@x", 3), Row(email, "c@x", 4)])
        .run(),
      "_id",
      ["_id"],
    );
  });
});
