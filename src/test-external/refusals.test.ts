import { expect } from "chai";
import "@antelopejs/interface-database/batch";
import type { Schema } from "@antelopejs/interface-database/schema";

import { sql } from "../statement";
import { OnSqlite, Quoted } from "../test/native-sql";
import { Native, RegisterSales, type SalesTables } from "./sales";

let sales: Schema<SalesTables>;

function Accounts() {
  return sales.instance().table("accounts");
}

async function Refusal(work: () => Promise<void>): Promise<string> {
  try {
    await work();
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return err.message;
  }
  throw new Error("the request was expected to be refused");
}

/** The first event a feed would deliver, which is where an iterated query first reaches the module. */
async function FirstEvent<T>(
  feed: AsyncIterable<T>,
): Promise<IteratorResult<T>> {
  const iterator = feed[Symbol.asyncIterator]();
  try {
    return await iterator.next();
  } finally {
    await iterator.return?.();
  }
}

async function AccountsUnchanged(): Promise<void> {
  const [row] = await Native(
    sql`SELECT (SELECT name FROM sales.accounts WHERE id = 1) AS name, (SELECT COUNT(*) FROM sales.accounts) AS count`,
  );
  expect(row.name).to.equal("Acct 1");
  expect(Number(row.count)).to.equal(20_000);
}

describe("what an external relation refuses", function () {
  this.timeout(30_000);
  before(async () => {
    sales = await RegisterSales();
  });

  after(AccountsUnchanged);

  const WRITES = [
    { stage: "insert", write: () => Accounts().insert({ name: "New" }) },
    {
      stage: "update",
      write: () => Accounts().get("1").update({ name: "Changed" }),
    },
    {
      stage: "replace",
      write: () => Accounts().get("1").replace({ name: "Replaced" }),
    },
    { stage: "delete", write: () => Accounts().get("1").delete() },
    {
      stage: "atomicMutation",
      write: () =>
        Accounts().atomicMutation("1", {
          type: "update",
          revisionField: "name",
          expectedRevision: "Acct 1",
          nextRevision: "Acct one",
          patch: {},
        }),
    },
  ];

  for (const { stage, write } of WRITES) {
    const expected = stage === "atomicMutation" ? stage : "may not write to";
    it(`refuses ${stage} on a relation the connected account may not write, naming it, and writes nothing`, async function () {
      if (OnSqlite() && stage !== "atomicMutation") {
        this.skip();
      }
      const message = await Refusal(async () => {
        await write().run();
      });
      expect(message)
        .to.contain(expected)
        .and.to.contain(Quoted("sales", "accounts"));
    });
  }

  it("refuses changes(), since the adapter keeps no change log on the client's database", async () => {
    const message = await Refusal(async () => {
      await FirstEvent(Accounts().changes());
    });
    expect(message)
      .to.contain("changes()")
      .and.to.contain(Quoted("sales", "accounts"));
  });

  it("refuses a batch, naming the relation, and writes nothing", async () => {
    const message = await Refusal(async () => {
      await sales
        .instance()
        .batch([
          Accounts().get("1").update({ name: "Acct one" }),
          Accounts().get("2"),
        ])
        .run();
    });
    expect(message)
      .to.contain("A batch is not supported on")
      .and.to.contain(Quoted("sales", "accounts"));
    await AccountsUnchanged();
  });

  it("refuses creating and destroying an instance", async () => {
    expect(
      await Refusal(async () => {
        await sales.createInstance("t1").run();
      }),
    ).to.contain("createInstance");
    expect(
      await Refusal(async () => {
        await sales.destroyInstance("t1").run();
      }),
    ).to.contain("destroyInstance");
  });

  it("lists no instances", async () => {
    expect(await sales.listInstances().run()).to.deep.equal([]);
  });

  for (const { description, read } of [
    {
      description: "get",
      read: () => sales.instance().table("raw_log").get("1"),
    },
    {
      description: "getAll without an index",
      read: () => sales.instance().table("raw_log").getAll(["1"]),
    },
    {
      description: "getAll by _id",
      read: () => sales.instance().table("raw_log").getAll(["1"], "_id"),
    },
  ]) {
    it(`refuses ${description} on a relation with no key, naming it`, async () => {
      const message = await Refusal(async () => {
        await read().run();
      });
      expect(message)
        .to.contain(Quoted("sales", "raw_log"))
        .and.to.contain("no _id");
    });
  }

  it("still reads a keyless relation by a field", async () => {
    const rows = await sales
      .instance()
      .table("raw_log")
      .getAll(["r1"], "msg")
      .run();
    expect(rows).to.have.length(1);
  });
});
