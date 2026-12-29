import { expect } from "chai";

import { Compiled } from "../../test/compiled";
import { IndexesSought } from "../../test/plans";
import { LISTED, Lists, type OtherKey } from "../lookup-list";
import { KeyIndex, RegisterSales, type SalesRow, Table } from "../sales";

const KEYS: readonly OtherKey[] = [
  {
    table: "accounts",
    key: "_id",
    index: KeyIndex("accounts"),
    strangers: ["042", "42abc", "", "99999999", 42, null],
  },
  {
    table: "accounts",
    key: "name",
    index: "accounts_name",
    strangers: ["ACCT 7", "😀", 7, null],
  },
  {
    table: "accounts",
    key: "external_ref",
    index: "accounts_external_ref",
    strangers: ["not-a-uuid", 1],
  },
  {
    table: "accounts",
    key: "revenue",
    index: "accounts_revenue",
    strangers: ["80.22", 80.221, null],
  },
  {
    table: "accounts",
    key: "created_at",
    index: "accounts_created",
    strangers: ["2026-01-01", 7],
  },
  {
    table: "accounts",
    key: "last_seen",
    index: "accounts_last_seen",
    strangers: ["2026-01-01", 7],
  },
  {
    table: "contacts",
    key: "_id",
    index: KeyIndex("contacts"),
    strangers: ["not-a-uuid", "", 1, null],
  },
  {
    table: "contacts",
    key: "account_id",
    index: "contacts_account",
    strangers: ["7.5", "9".repeat(30), 7],
  },
];

describe("the indexes SQL Server reads an external relation through", function () {
  this.timeout(60_000);

  before(async () => {
    await RegisterSales();
  });

  for (const { table, key, index, strangers } of KEYS) {
    const unread = table === "accounts" ? "meta" : "first_name";
    const projections = [
      ["the table", () => Table(table)],
      ["a 'without'", () => Table(table).without(unread).cast<SalesRow>()],
      [
        "a 'pluck' then a 'without'",
        () =>
          Table(table)
            .pluck("_id", key, unread)
            .without(unread)
            .cast<SalesRow>(),
      ],
    ] as const;
    for (const [through, other] of projections) {
      it(`finds the rows whose '${key}' a list names through ${index}, read through ${through}`, async () => {
        const rows = await Table(table).orderBy("_id").slice(0, 50).run();
        const listed = LISTED.map((place) => rows[place]);
        const lookedUp = Lists([
          ...strangers,
          ...listed.map((row) => row[key]),
          listed[0][key],
        ]).lookup(other(), "found", key);
        for (const { found } of await lookedUp.run()) {
          expect(found.map((row: SalesRow) => row._id)).to.have.members(
            listed.map((row) => row._id),
          );
        }
        expect(await IndexesSought(Compiled(lookedUp))).to.include(index);
      });
    }
  }
});
