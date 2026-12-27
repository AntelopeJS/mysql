import { expect } from "chai";
import type {
  SchemaDefinition,
  TableDefinition,
} from "@antelopejs/interface-database/schema";
import { Schema } from "@antelopejs/interface-database/schema";

import { GetOptions } from "../config";
import { Schemas, WaitForIndexes } from "../implementations/database/schema";
import { Reconnect } from "./tables";

const RETYPED = "redeclared_retyped";
const CUT = "redeclared_cut";
const LONG =
  "a_name_longer_than_any_engine_lets_a_column_have_a_name_longer_than_any_engine_lets_a_column_have_a_name_longer_than_any_engine_lets_a_column_have_";

interface Row {
  _id: string;
  city?: string | number | null;
  size?: number;
  open?: boolean;
  at?: Date;
  meta?: { v: number };
  tags?: string[];
  [LONG]?: string | null;
}

const TYPES = {
  city: "string",
  size: "number",
  open: "boolean",
  at: "date",
  meta: "object",
  tags: "string[]",
} as const;

const FIRST = {
  city: "Paris",
  size: 1,
  open: true,
  at: new Date("2024-01-02T03:04:05.678Z"),
  meta: { v: 1 },
  tags: ["old"],
};

const LAST = {
  city: "Lyon",
  size: 2,
  open: false,
  at: new Date("2025-06-07T08:09:10.111Z"),
  meta: { v: 2 },
  tags: ["new"],
};

function Definition(fields: TableDefinition["fields"]): SchemaDefinition {
  return { items: { fields, indexes: {} } };
}

/** One schema, whose definition a project changes from one start to the next. */
function Project(schemaId: string) {
  const schema = new Schema<{ items: Row }>(schemaId, Definition({}));
  const items = schema.instance().table("items");
  return {
    items,
    declare: async (fields: TableDefinition["fields"]) => {
      await Schemas.register(schemaId, Definition(fields));
      await WaitForIndexes(schemaId);
    },
    /** The city of a row, null where it holds none. */
    cityOf: async (id: string) => (await items.get(id).run())?.city ?? null,
  };
}

describe("a field left undeclared, written, then declared again", function () {
  this.timeout(60_000);
  const schemas: string[] = [];

  function Started(schemaId: string) {
    schemas.push(schemaId);
    return Project(schemaId);
  }

  after(() => {
    for (const schemaId of schemas) {
      Schemas.unregister(schemaId);
    }
  });

  it("reads the value written last, of every type, and the old one where none was written", async () => {
    const { items, declare } = Started("redeclared_types");
    await declare(TYPES);
    await items
      .insert([
        { _id: "changed", ...FIRST },
        { _id: "left", ...FIRST },
      ])
      .run();
    await declare({});
    await items.get("changed").update(LAST).run();
    await items.insert({ _id: "new", ...LAST }).run();
    await declare(TYPES);
    expect(await items.orderBy("_id").run()).to.deep.equal([
      { _id: "changed", ...LAST },
      { _id: "left", ...FIRST },
      { _id: "new", ...LAST },
    ]);
  });

  it("finds the rows by the value written last, through an index too", async () => {
    const { items, declare } = Started("redeclared_filter");
    await declare({ city: "string" });
    await items.insert({ _id: "a", city: "Paris" }).run();
    await declare({});
    await items.get("a").update({ city: "Lyon" }).run();
    await Schemas.register("redeclared_filter", {
      items: { fields: { city: "string" }, indexes: { city: {} } },
    });
    await WaitForIndexes("redeclared_filter");
    const ids = async (city: string) => {
      const rows = await items.filter((row) => row.key("city").eq(city)).run();
      return rows.map((row) => row._id);
    };
    expect(await ids("Lyon")).to.deep.equal(["a"]);
    expect(await ids("Paris")).to.deep.equal([]);
  });

  it("reads no old value where the last one is null or of another type", async () => {
    const { items, declare, cityOf } = Started("redeclared_unheld");
    await declare({ city: "string" });
    await items
      .insert([
        { _id: "null", city: "Paris" },
        { _id: "typed", city: "Paris" },
      ])
      .run();
    await declare({});
    await items.get("null").update({ city: null }).run();
    await items.get("typed").update({ city: 42 }).run();
    await declare({ city: "string" });
    expect(await cityOf("null")).to.equal(null);
    expect(
      await items
        .filter((row) => row.key("city").eq("Paris"))
        .count()
        .run(),
    ).to.equal(0);
    await declare({});
    expect(await cityOf("typed")).to.equal(42);
  });

  it("keeps what was written while the field was declared, whatever was there before", async () => {
    const { items, declare, cityOf } = Started("redeclared_older");
    await items
      .insert([
        { _id: "null", city: null },
        { _id: "typed", city: 42 },
      ])
      .run();
    await declare({ city: "string" });
    await items.get("null").update({ city: "Bergen" }).run();
    await items.get("typed").update({ city: "Ulm" }).run();
    await declare({ city: "string" });
    await declare({});
    await declare({ city: "string" });
    expect(await cityOf("null")).to.equal("Bergen");
    expect(await cityOf("typed")).to.equal("Ulm");
  });

  it("reads the value written last each time the field comes back", async () => {
    const { items, declare, cityOf } = Started("redeclared_twice");
    await declare({ city: "string" });
    await items.insert({ _id: "a", city: "Paris" }).run();
    for (const [undeclared, declared] of [
      ["Lyon", "Metz"],
      ["Oslo", "Rome"],
    ]) {
      await declare({});
      await items.get("a").update({ city: undeclared }).run();
      await declare({ city: "string" });
      expect(await cityOf("a")).to.equal(undeclared);
      await items.get("a").update({ city: declared }).run();
      await declare({ city: "string" });
      expect(await cityOf("a")).to.equal(declared);
    }
  });
});

describe("a field declared again whose name is longer than its column's", function () {
  this.timeout(60_000);

  after(() => {
    Schemas.unregister(CUT);
  });

  it("reads the value written last, and keeps what was written while it was declared", async () => {
    const { items, declare } = Project(CUT);
    await items.insert({ _id: "older", [LONG]: null }).run();
    await declare({ [LONG]: "string" });
    await items
      .get("older")
      .update({ [LONG]: "Bergen" })
      .run();
    await items.insert({ _id: "changed", [LONG]: "Paris" }).run();
    await declare({});
    await items
      .get("changed")
      .update({ [LONG]: "Lyon" })
      .run();
    await declare({ [LONG]: "string" });
    expect((await items.get("older").run())?.[LONG]).to.equal("Bergen");
    expect((await items.get("changed").run())?.[LONG]).to.equal("Lyon");
  });
});

describe("a field declared again as another type", function () {
  this.timeout(60_000);

  after(() => {
    Schemas.unregister(RETYPED);
  });

  it("reads the value written last under destructive migrations", async () => {
    const { items, declare, cityOf } = Project(RETYPED);
    await declare({ city: "string" });
    await items
      .insert([
        { _id: "changed", city: "1" },
        { _id: "left", city: "2" },
      ])
      .run();
    await declare({});
    await items.get("changed").update({ city: 3 }).run();
    const options = GetOptions();
    try {
      await Reconnect({ ...options, migrations: "destructive" });
      await declare({ city: "number" });
      expect(await cityOf("changed")).to.equal(3);
      expect(await cityOf("left")).to.equal(2);
    } finally {
      await Reconnect(options);
    }
  });
});
