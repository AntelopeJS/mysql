import { expect } from "chai";
import {
  IsDuplicateKeyError,
  Schema,
  type WriteEvent,
  WriteObservers,
} from "@antelopejs/interface-database";
import { IsBatchNotAppliedError } from "@antelopejs/interface-database/batch";

interface Account {
  _id?: string;
  balance: number;
  revision?: string;
}

interface Transfer {
  _id?: string;
  amount: number;
  reference: string;
}

const schema = new Schema<{ accounts: Account; transfers: Transfer }>(
  "batches",
  {
    accounts: {
      fields: { balance: "number", revision: "string" },
      indexes: {},
    },
    transfers: {
      fields: { amount: "number", reference: "string" },
      indexes: { reference: { unique: true } },
    },
  },
);
const bank = schema.instance("bank");
const accounts = bank.table("accounts");
const transfers = bank.table("transfers");

const OPENING_BALANCE = 1000;
const CONCURRENT_BATCHES = 8;

/** Moves one unit between two accounts, and records it. */
function Move(from: string, to: string, reference: string) {
  return bank.batch([
    accounts
      .get(from)
      .update((row) => ({ balance: row.key("balance").sub(1) })),
    accounts.get(to).update((row) => ({ balance: row.key("balance").add(1) })),
    transfers.insert({ amount: 1, reference }),
  ]);
}

/** Every stored row, read back on its own after the batch. */
async function Stored() {
  const [held, moved] = await Promise.all([
    accounts.orderBy("_id").run(),
    transfers.orderBy("reference").run(),
  ]);
  return {
    balances: held.map(({ _id, balance }) => [_id, balance]),
    references: moved.map(({ reference }) => reference),
  };
}

async function Refusal(batch: PromiseLike<unknown>): Promise<Error> {
  const [settled] = await Promise.allSettled([batch]);
  if (settled.status === "rejected" && settled.reason instanceof Error) {
    return settled.reason;
  }
  return expect.fail("the batch should have been refused");
}

describe("batch", function () {
  this.timeout(60_000);

  before(async () => {
    await schema.createInstance("bank").run();
  });

  beforeEach(async () => {
    await accounts.delete().run();
    await transfers.delete().run();
    await accounts
      .insert([
        { _id: "a", balance: OPENING_BALANCE, revision: "a1" },
        { _id: "b", balance: OPENING_BALANCE, revision: "b1" },
      ])
      .run();
    await transfers.insert({ amount: 1, reference: "taken" }).run();
  });

  after(async () => {
    await schema.destroyInstance("bank").run();
  });

  it("stores every write, answers each query in order, and lets a read see the writes before it", async () => {
    const results = await bank
      .batch([
        accounts.get("a").update({ balance: 1 }),
        accounts.get("a").key("balance"),
        transfers.insert({ _id: "t", amount: 1, reference: "new" }),
        accounts.insert(
          [
            { _id: "b", balance: 2 },
            { _id: "c", balance: 3 },
          ],
          { conflict: "update" },
        ),
        accounts.get("missing").delete(),
      ])
      .run();

    expect(results).to.deep.equal([1, 1, ["t"], ["b", "c"], 0]);
    expect(await Stored()).to.deep.equal({
      balances: [
        ["a", 1],
        ["b", 2],
        ["c", 3],
      ],
      references: ["new", "taken"],
    });
  });

  it("stores none of its writes when one in the middle fails", async () => {
    const before = await Stored();

    const error = await Refusal(
      bank
        .batch([
          accounts.get("a").update({ balance: 0 }),
          accounts.insert({ _id: "c", balance: 0 }),
          transfers.insert({ amount: 1, reference: "taken" }),
          accounts.get("b").delete(),
        ])
        .run(),
    );

    expect(IsDuplicateKeyError(error) && error.index).to.equal("reference");
    expect(await Stored()).to.deep.equal(before);
  });

  it("stores none of its writes when an atomic mutation in it does not apply", async () => {
    const before = await Stored();
    const guarded = (id: string, expectedRevision: string) =>
      accounts.atomicMutation(id, {
        type: "update",
        revisionField: "revision",
        expectedRevision,
        nextRevision: `${id}2`,
        patch: { balance: 0 },
      });

    const error = await Refusal(
      bank.batch([guarded("a", "a1"), guarded("b", "stale")]).run(),
    );

    expect(IsBatchNotAppliedError(error) && error.position).to.equal(2);
    expect(await Stored()).to.deep.equal(before);
    expect(
      await bank.batch([guarded("a", "a1"), guarded("b", "b1")]).run(),
    ).to.deep.equal(["applied", "applied"]);
  });

  it("tells write observers of each write of a stored batch, and nothing of a refused one", async () => {
    const seen: [string, string][] = [];
    const record = ({ schema: id, table, operation }: WriteEvent) => {
      if (id === schema.id) {
        seen.push([table, operation]);
      }
    };
    WriteObservers.register(record);

    await Move("a", "b", "new").run();
    await Refusal(Move("a", "b", "taken").run());
    WriteObservers.unregister(record);

    expect(seen).to.deep.equal([
      ["accounts", "update"],
      ["accounts", "update"],
      ["transfers", "insert"],
    ]);
  });

  it("runs again after a deadlock or a lock wait, so batches that lock rows in opposite orders all apply once", async () => {
    await Promise.all(
      Array.from({ length: CONCURRENT_BATCHES }, (_, at) =>
        (at % 2 === 0
          ? Move("a", "b", `move-${at}`)
          : Move("b", "a", `move-${at}`)
        ).run(),
      ),
    );

    const { balances, references } = await Stored();
    expect(balances).to.deep.equal([
      ["a", OPENING_BALANCE],
      ["b", OPENING_BALANCE],
    ]);
    expect(references).to.have.length(CONCURRENT_BATCHES + 1);
  });
});
