import { expect } from "chai";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { GetDialect } from "../connection";
import { WaitForIndexes } from "../implementations/database/schema";
import { Compiled } from "./compiled";
import { PerFamily } from "./native-sql";
import { RowsRead } from "./plans";

interface Reading {
  _id: string;
  city: string;
  value?: number;
  meta?: string | null;
  note?: string;
}

interface Tables {
  readings: Reading;
}

const SCHEMA_ID = "group_after_map";
const INSTANCE = "one";

const DEFINITION: SchemaDefinition = {
  readings: {
    fields: { city: "string", value: "number" },
    indexes: {},
  },
};

/** Whether a number column stores a number JSON cannot hold. */
const HoldsInfinity = () =>
  PerFamily({ mysql: false, postgres: true, sqlite: true, sqlserver: false });

const Largest = () => (HoldsInfinity() ? Number.POSITIVE_INFINITY : 9);

const Seeded = (): Reading[] => [
  { _id: "1", city: "liege", value: 0, meta: null },
  { _id: "2", city: "Liege", value: 4 },
  { _id: "3", city: "liège", value: 6, meta: "x" },
  { _id: "4", city: "liege", value: Largest(), meta: "x" },
  { _id: "5", city: "Liege", value: 1, note: "kept" },
];

let schema: Schema<Tables>;

function Readings() {
  return schema.instance(INSTANCE).table("readings");
}

/** Each reading beside the groups of all of them, over a count that a first `map` merges into each. */
function GroupedBesideEach() {
  return Readings().map((outer) => ({
    id: outer.key("_id"),
    groups: Readings()
      .map((row) =>
        row.merge({
          elsewhere: Readings()
            .filter((other) => other.key("city").ne(row.key("city")))
            .count(),
        }),
      )
      .map((row) => row.merge({ outer: outer.key("_id") }))
      .group("city", (rows, city) => ({
        city,
        elsewhere: rows.sum("elsewhere"),
      })),
  }));
}

const MOST_ROWS_READ = 5000;

describe("a group after a map that returns a record", function () {
  this.timeout(30_000);

  before(async () => {
    schema = new Schema<Tables>(SCHEMA_ID, DEFINITION);
    await WaitForIndexes(SCHEMA_ID);
    await schema.createInstance(INSTANCE).run();
    await Readings().insert(Seeded()).run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("groups a stored null with a missing value, inside a list of keys", async () => {
    const groups = await Readings()
      .map((row) => ({ key: [row.key("meta"), row.key("value").gt(3)] }))
      .group("key", (rows, key) => ({ key, count: rows.count() }))
      .run();
    expect(groups).to.have.deep.members([
      { key: [null, false], count: 2 },
      { key: [null, true], count: 1 },
      { key: ["x", true], count: 2 },
    ]);
  });

  it("answers 0 rather than -0 for a computed key", async () => {
    const keys = await Readings()
      .filter((row) => row.key("value").eq(0))
      .map((row) => ({ negated: row.key("value").mul(-1) }))
      .group("negated", (_rows, negated) => negated)
      .run();
    expect(keys.map((key) => Object.is(key, 0))).to.deep.equal([true]);
  });

  it("leaves a number json cannot hold out of the figures", async function () {
    if (!HoldsInfinity()) {
      this.skip();
    }
    const figures = await Readings()
      .map((row) => ({ city: row.key("city"), value: row.key("value") }))
      .group("city", (rows, city) => ({
        city,
        sum: rows.sum("value"),
        max: rows.max("value"),
      }))
      .run();
    expect(figures).to.have.deep.members([
      { city: "liege", sum: 0, max: 0 },
      { city: "Liege", sum: 5, max: 4 },
      { city: "liège", sum: 6, max: 6 },
    ]);
  });

  it("runs when the group reads no member that binds a value", async () => {
    const counts = await Readings()
      .map((row) => ({
        city: row.key("city"),
        unread: row.key("note").default("none"),
      }))
      .group("city", (rows) => rows.count())
      .run();
    expect(counts).to.have.members([2, 2, 1]);
  });

  it("sums a count merged two maps ahead, beside each row of the query outside", async () => {
    const beside = await GroupedBesideEach().run();

    expect(beside.map(({ id }) => id)).to.have.members(
      Seeded().map(({ _id }) => _id),
    );
    for (const { groups } of beside) {
      expect(groups).to.have.deep.members([
        { city: "liege", elsewhere: 6 },
        { city: "Liege", elsewhere: 6 },
        { city: "liège", elsewhere: 4 },
      ]);
    }
  });

  it("does not count again at each read of the merged row on MariaDB", async function () {
    if (GetDialect().id !== "mariadb") {
      this.skip();
    }

    expect(await RowsRead(Compiled(GroupedBesideEach()))).to.be.within(
      1,
      MOST_ROWS_READ,
    );
  });
});
