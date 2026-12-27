import { expect } from "chai";
import type { StagedObject } from "@antelopejs/interface-database/common";
import { Schema } from "@antelopejs/interface-database/schema";

import { type Sql, param, sql } from "../statement";
import { WaitForIndexes } from "../implementations/database/schema";
import { CompeteFor } from "./compete";
import { BuiltObject } from "./native-sql";
import { PhysicalTable, StoredTable } from "./tables";

interface RecordValue {
  _id: string;
  revision?: string;
  value: string;
}

interface Tables {
  records: RecordValue;
  overflow: RecordValue;
}

const SCHEMA_ID = "atomic_contention";
const INSTANCE = "tenant";
const ID = "record";

const schema = new Schema<Tables>(SCHEMA_ID, {
  records: { fields: { revision: "string", value: "string" }, indexes: {} },
  overflow: { fields: { value: "string" }, indexes: {} },
});
const records = () => schema.instance(INSTANCE).table("records");
const overflow = () => schema.instance(INSTANCE).table("overflow");

/** The write the test makes first, by hand, on the one row of a table. */
function Winner(tableId: keyof Tables, set: Sql): Sql {
  return sql`UPDATE ${StoredTable(SCHEMA_ID, tableId)} SET ${set} WHERE _instance = ${param(INSTANCE)} AND _id = ${param(ID)}`;
}

function Compete<T>(
  tableId: keyof Tables,
  winner: Sql,
  query: StagedObject & { run(): Promise<T> },
): Promise<T> {
  return CompeteFor(`%${PhysicalTable(SCHEMA_ID, tableId)}%`, winner, query);
}

const REVISED = sql`revision = 'next-a', value = 'writer-a'`;

const StaleOf = (rows: ReturnType<typeof records>) =>
  rows.filter((row) => row.key("revision").eq("old"));
const Stale = () => StaleOf(records());

const REPLACED = sql`value = 'writer-a'`;

const SELECTIONS = {
  "a filter": Stale,
  "a filter and a bound": () => Stale().slice(0, 1),
  "a filter, a sort and a bound": () => Stale().orderBy("value").slice(0, 1),
  "a bound and a filter": () => StaleOf(records().slice(0, 1)),
  "a sort, an offset and a filter": () =>
    StaleOf(records().orderBy("value").slice(0)),
  "a bound the query computes and a filter": () =>
    StaleOf(records().orderBy("value").slice(0, records().count())),
  "a filter between two bounds": () =>
    StaleOf(records().slice(0, 2)).orderBy("value").slice(0, 1),
};

describe("writes that wait for a row another transaction changes", function () {
  this.timeout(60_000);

  before(() => WaitForIndexes(SCHEMA_ID));

  beforeEach(async () => {
    await records().delete().run();
    await records()
      .insert({ _id: ID, revision: "old", value: "initial" })
      .run();
  });

  for (const [selection, Selected] of Object.entries(SELECTIONS)) {
    const Patch = () =>
      Selected().update({ revision: "next-b", value: "writer-b" });

    it(`do not update a row that left ${selection}`, async () => {
      expect(
        await Compete("records", Winner("records", REVISED), Patch()),
      ).to.equal(0);
      expect(await records().get(ID).run()).to.include({
        revision: "next-a",
        value: "writer-a",
      });
    });

    it(`do not replace a row that left ${selection}`, async () => {
      const replacement = Selected().replace({ value: "writer-b" });
      expect(
        await Compete("records", Winner("records", REVISED), replacement),
      ).to.equal(0);
      expect(await records().get(ID).run()).to.include({
        revision: "next-a",
        value: "writer-a",
      });
    });

    it(`do not delete a row that left ${selection}`, async () => {
      const removal = Selected().delete();
      expect(
        await Compete("records", Winner("records", REVISED), removal),
      ).to.equal(0);
      expect(await records().count().run()).to.equal(1);
    });

    it(`update a row that changed and still meets ${selection}`, async () => {
      expect(
        await Compete("records", Winner("records", REPLACED), Patch()),
      ).to.equal(1);
      expect((await records().get(ID).run())?.value).to.equal("writer-b");
    });

    it(`delete a row that changed and still meets ${selection}`, async () => {
      const removal = Selected().delete();
      expect(
        await Compete("records", Winner("records", REPLACED), removal),
      ).to.equal(1);
      expect(await records().count().run()).to.equal(0);
    });
  }

  it("applies one of two atomic patches of the same revision", async () => {
    const second = records().atomicMutation(ID, {
      type: "update",
      revisionField: "revision",
      expectedRevision: "old",
      nextRevision: "next-b",
      patch: { value: "writer-b" },
    });
    expect(
      await Compete("records", Winner("records", REVISED), second),
    ).to.equal("not-applied");
    expect(await records().get(ID).run()).to.include({
      revision: "next-a",
      value: "writer-a",
    });
  });

  it("does not atomically delete a row whose revision changed while it waited", async () => {
    const second = records().atomicMutation(ID, {
      type: "delete",
      revisionField: "revision",
      expectedRevision: "old",
    });
    expect(
      await Compete("records", Winner("records", REVISED), second),
    ).to.equal("not-applied");
    expect((await records().get(ID).run())?.value).to.equal("writer-a");
  });

  it("checks a scalar's equality again after the update it waited for", async () => {
    const second = records().atomicMutation(ID, {
      type: "deleteIfEqual",
      field: "value",
      expectedValue: "initial",
    });
    expect(
      await Compete("records", Winner("records", REVISED), second),
    ).to.equal("not-applied");
    expect((await records().get(ID).run())?.value).to.equal("writer-a");
  });

  it("bootstraps an undeclared revision once", async () => {
    await overflow().delete().run();
    await overflow().insert({ _id: ID, value: "initial" }).run();
    const second = overflow().atomicMutation(ID, {
      type: "update",
      revisionField: "revision",
      expectedRevision: { kind: "missing" },
      nextRevision: "next-b",
      patch: { value: "writer-b" },
    });
    const revision = BuiltObject({ revision: sql`'next-a'` });
    const first = Winner(
      "overflow",
      sql`_extra = ${revision}, value = 'writer-a'`,
    );
    expect(await Compete("overflow", first, second)).to.equal("not-applied");
    expect(await overflow().get(ID).run()).to.include({
      revision: "next-a",
      value: "writer-a",
    });
  });
});
