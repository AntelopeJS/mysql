import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database";
import "@antelopejs/interface-database/batch";

interface Account {
  _id?: string;
  balance: number;
}

interface Transfer {
  _id?: string;
  receipt: string;
}

const AMOUNT = 30;
const schema = new Schema<{ accounts: Account; transfers: Transfer }>(
  "batch-demo",
  {
    accounts: { fields: { balance: "number" }, indexes: {} },
    transfers: {
      fields: { receipt: "string" },
      indexes: { receipt: { unique: true } },
    },
  },
);
const bank = schema.instance("bank");
const accounts = bank.table("accounts");
const transfers = bank.table("transfers");

/** Alice pays Bob. A receipt that was used before makes the second of the three writes fail. */
function Payment(receipt: string) {
  return [
    accounts
      .get("alice")
      .update((row) => ({ balance: row.key("balance").sub(AMOUNT) })),
    transfers.insert({ receipt }),
    accounts
      .get("bob")
      .update((row) => ({ balance: row.key("balance").add(AMOUNT) })),
  ] as const;
}

async function OneByOne(receipt: string) {
  for (const query of Payment(receipt)) {
    await query.run();
  }
}

async function InBatch(receipt: string) {
  await bank.batch(Payment(receipt)).run();
}

/** Runs a payment on fresh accounts, prints the balances it leaves, and answers their total. */
async function Show(title: string, pay?: () => Promise<void>): Promise<number> {
  await accounts.delete().run();
  await transfers.delete().run();
  await accounts
    .insert([
      { _id: "alice", balance: 100 },
      { _id: "bob", balance: 100 },
    ])
    .run();
  await transfers.insert({ receipt: "used" }).run();
  const [outcome] = await Promise.allSettled([pay?.()]);
  const rows = await accounts.orderBy("_id").run();
  const total = rows.reduce((sum, { balance }) => sum + balance, 0);
  const balances = rows.map(({ _id, balance }) =>
    `${_id} ${balance}`.padEnd(10),
  );
  const failure = outcome.status === "rejected" ? "  (a write failed)" : "";
  process.stdout.write(
    `    ${title.padEnd(36)} ${balances.join("   ")}   total ${total}${failure}\n`,
  );
  return total;
}

describe("Alice pays Bob 30, in three writes", () => {
  before(() => schema.createInstance("bank").run());
  after(() => schema.destroyInstance("bank").run());

  it("moved the money whole, or not at all, in a batch", async () => {
    const total = await Show("before");
    await Show("one by one, the second write fails", () => OneByOne("used"));
    expect(
      await Show("in a batch, the second write fails", () => InBatch("used")),
    ).to.equal(total);
    expect(
      await Show("in a batch, every write succeeds", () => InBatch("new")),
    ).to.equal(total);
  });
});
