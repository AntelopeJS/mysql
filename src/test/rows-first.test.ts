import { expect } from "chai";
import {
  Schema,
  type TableDefinition,
} from "@antelopejs/interface-database/schema";

import { Schemas, WaitForIndexes } from "../implementations/database/schema";
import { Compiled } from "./compiled";
import { OnMysql, OnSqlite, OnSqlServer } from "./native-sql";
import { RowsRead } from "./plans";
import { Analyze } from "./tables";

interface Item {
  _id: string;
  name: string | null;
  label: string;
  rank: number;
}

const SCHEMA_ID = "rows_first";
const INSTANCE = "one";
const ITEMS = 300;
const PAGE = 10;

const schema = new Schema<{ items: Item }>(SCHEMA_ID, {
  items: {
    fields: {
      name: "string",
      label: "string",
      rank: "number",
    },
    indexes: { name: {}, rank: {} },
  },
});

function Id(n: number): string {
  return `item-${String(n).padStart(3, "0")}`;
}

/** Items whose ranks run against their ids, and whose labels run with them. */
const ALL_ITEMS = Array.from({ length: ITEMS }, (_, n): Item => ({
  _id: Id(n),
  name: n % 10 === 0 ? null : `name-${n % 7}`,
  label: `label-${String(n).padStart(3, "0")}`,
  rank: ITEMS - n,
}));

function Items() {
  return schema.instance(INSTANCE).table("items");
}

function IdsOf(rows: readonly { _id: string }[]): string[] {
  return rows.map(({ _id }) => _id);
}

function UseItems() {
  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await schema.createInstance(INSTANCE).run();
    await Items().insert(ALL_ITEMS).run();
    await Analyze(SCHEMA_ID, "items");
  });

  after(() => schema.destroyInstance(INSTANCE).run());
}

const merged = () =>
  Items().map((item) => item.merge({ next: item.key("rank").add(1) }));
const picked = () => Items().pluck("_id", "name", "rank");

describe("the rows read for a filter or a page after a projection", function () {
  this.timeout(60_000);
  UseItems();

  const cut = () => Items().without("label");
  const record = () =>
    Items().map((item) => ({
      _id: item.key("_id"),
      title: item.key("name"),
      rank: item.key("rank"),
    }));
  const costs = {
    "a merge, then a sorted page": () =>
      merged().orderBy("rank").slice(0, PAGE),
    "a merge, then a filter": () =>
      merged().filter((item) => item.key("rank").le(PAGE)),
    "a pluck, then a sorted page": () =>
      picked().orderBy("rank").slice(0, PAGE),
    "a without, then a filter": () =>
      cut().filter((item) => item.key("rank").le(PAGE)),
    "a record, then a sorted page": () =>
      record().orderBy("rank").slice(0, PAGE),
    "two projections, then a filter": () =>
      merged()
        .pluck("rank", "next")
        .filter((item) => item.key("rank").le(PAGE)),
  };
  for (const [name, rows] of Object.entries(costs)) {
    it(`reads the rows it answers and no other: ${name}`, async function () {
      if (!OnMysql()) {
        this.skip();
      }
      expect(await RowsRead(Compiled(rows()))).to.be.below(ITEMS);
    });
  }

  it("are those a count reads, with no document made of them", async function () {
    if (!OnMysql()) {
      this.skip();
    }
    const plain = await RowsRead(Compiled(Items().count()));
    expect(await RowsRead(Compiled(merged().count()))).to.equal(plain);
  });
});

describe("a filter or a page after a projection", function () {
  this.timeout(60_000);
  UseItems();

  it("sorts and filters by what a merge laid over a field, not by the field", async () => {
    const turned = () =>
      Items().map((item) =>
        item.merge({ rank: item.key("rank").mul(-1), _id: item.key("label") }),
      );
    const page = await turned().orderBy("rank").slice(0, 2).run();
    expect(page.map(({ rank }) => rank)).to.deep.equal([-300, -299]);
    const found = turned().filter((item) => item.key("rank").gt(-3));
    const byId = await found.orderBy("_id", "desc").slice(0, 5).run();
    expect(IdsOf(byId)).to.deep.equal(["label-299", "label-298"]);
    const kept = turned().filter((item) => item.key("_id").eq(Id(1)));
    expect(await kept.run()).to.deep.equal([]);
  });

  it("reads a field a projection dropped as absent", async () => {
    const named = Items()
      .without("rank")
      .filter((item) => item.cast<Item>().key("rank").gt(0));
    expect(await named.run()).to.deep.equal([]);
    const page = await Items()
      .pluck("_id", "name")
      .cast<Item>()
      .orderBy("rank")
      .slice(0, 2)
      .run();
    expect(IdsOf(page)).to.deep.equal([Id(0), Id(1)]);
  });

  it("reads a member by the field a record gave it, whatever field has its name", async () => {
    const swapped = Items().map((item) => ({
      _id: item.key("label"),
      label: item.key("_id"),
      name: item.key("name"),
    }));
    const found = await swapped
      .filter((item) => item.key("_id").eq("label-004"))
      .run();
    expect(found).to.deep.equal([
      { _id: "label-004", label: Id(4), name: "name-4" },
    ]);
    const [last] = await swapped.orderBy("label", "desc").slice(0, 1).run();
    expect(last.label).to.equal(Id(ITEMS - 1));
    const unnamed = await Items()
      .map((item) => ({ _id: item.key("_id"), rank: item.key("name") }))
      .orderBy("_id")
      .filter((item) => item.key("rank").eq(null))
      .slice(0, 2)
      .run();
    expect(IdsOf(unnamed)).to.deep.equal([Id(0), Id(10)]);
  });

  it("follows a name through two projections", async () => {
    const rows = Items()
      .map((item) => ({ _id: item.key("_id"), a: item.key("rank") }))
      .map((item) => ({ _id: item.key("_id"), b: item.key("a") }));
    const [first] = await rows.orderBy("b").slice(0, 1).run();
    expect(first).to.deep.equal({ _id: Id(ITEMS - 1), b: 1 });
  });

  it("filters the rows a bound before the projection kept", async () => {
    const kept = await Items()
      .orderBy("rank")
      .slice(0, 5)
      .map((item) => item.merge({ next: 1 }))
      .filter((item) => item.key("rank").ge(4))
      .orderBy("rank", "desc")
      .slice(0, 5)
      .run();
    expect(kept.map(({ rank }) => rank)).to.deep.equal([5, 4]);
  });

  it("settles ties as the documents' sort does, page after page", async () => {
    const listed: string[] = [];
    for (let from = 0; from < ITEMS; from += 70) {
      const page = picked().orderBy("name", "desc").slice(from, 70);
      listed.push(...IdsOf(await page.run()));
    }
    expect(listed).to.have.lengthOf(ITEMS);
    expect(new Set(listed).size).to.equal(ITEMS);
  });

  it("reads as null an infinity that a merge kept", async function () {
    if (OnMysql() || OnSqlServer()) {
      this.skip();
    }
    const endless = { _id: "endless", name: "none", label: "none" };
    await Items()
      .insert({ ...endless, rank: Number.POSITIVE_INFINITY })
      .run();
    const page = await Items()
      .map((item) => item.merge({ next: 1 }))
      .map((item) => item.merge({ place: item.key("rank").default(7) }))
      .orderBy("place")
      .slice(0, 8)
      .run();
    await Items().get(endless._id).delete().run();
    const places = page.map(({ _id, place }) => [_id, place]);
    expect(places.slice(0, 2)).to.deep.equal([
      [Id(ITEMS - 1), 1],
      [Id(ITEMS - 2), 2],
    ]);
    expect(places).to.deep.include([endless._id, 7]);
  });

  it("counts the rows of a projection, within its bounds", async () => {
    expect(await merged().count().run()).to.equal(ITEMS);
    const page = Items().orderBy("rank").slice(0, 5);
    const bounded = page.map((item) => item.merge({ next: 1 }));
    expect(await bounded.count().run()).to.equal(5);
    const names = Items().map((item) => ({ name: item.key("name") }));
    expect(await names.distinct("name").count().run()).to.equal(8);
  });
});

const REDECLARED = "rows_first_redeclared";

interface Visit {
  _id: string;
  city: string | null;
  seen?: boolean;
}

const visits = new Schema<{ visits: Visit }>(REDECLARED, {
  visits: { fields: {}, indexes: {} },
});

async function DeclareVisits(fields: TableDefinition["fields"]) {
  await Schemas.register(REDECLARED, { visits: { fields, indexes: {} } });
  await WaitForIndexes(REDECLARED);
}

describe("a projection filtered by a field that was undeclared when some rows were written", function () {
  this.timeout(60_000);

  after(() => Schemas.unregister(REDECLARED));

  it("keeps the rows whose document holds the value", async function () {
    if (OnSqlServer()) {
      this.skip();
    }
    const table = visits.instance().table("visits");
    await DeclareVisits({});
    await table
      .insert([
        { _id: "null-first", city: null },
        { _id: "null-kept", city: null },
        { _id: "moved", city: "Bergen" },
      ])
      .run();
    await DeclareVisits({ city: "string" });
    await table.get("null-first").update({ city: "Bergen" }).run();
    const projections = {
      merge: table.map((visit) => visit.merge({ seen: true })).cast<Visit>(),
      pluck: table.pluck("_id", "city").cast<Visit>(),
      ...(!OnSqlite() && { without: table.without("seen").cast<Visit>() }),
      record: table
        .map((visit) => ({ _id: visit.key("_id"), city: visit.key("city") }))
        .cast<Visit>(),
    };
    for (const [name, projected] of Object.entries(projections)) {
      const documents = await projected.orderBy("_id").run();
      const expected = documents.filter(({ city }) => city === "Bergen");
      const found = await projected
        .filter((visit) => visit.key("city").eq("Bergen"))
        .orderBy("_id")
        .run();
      expect(found, name).to.deep.equal(expected);
      expect(IdsOf(found), name).to.include("moved");
      const joined = await table
        .joinInner(
          projected,
          (visit, other) => other.key("_id").eq(visit.key("_id")),
          (_, other) => ({ _id: other.key("_id"), city: other.key("city") }),
        )
        .orderBy("_id")
        .run();
      const cities = joined.filter(({ city }) => city === "Bergen");
      expect(IdsOf(cities), name).to.deep.equal(IdsOf(expected));
    }
  });
});
