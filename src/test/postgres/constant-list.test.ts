import { expect } from "chai";
import { ValueProxy } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

import { AcquireConnection } from "../../connection";
import { sql } from "../../statement";
import { StoredTable } from "../tables";

type Scalar = string | number | boolean | Date;

interface Row {
  _id: string;
  text?: string | null;
  number?: number | null;
  boolean?: boolean | null;
  date?: Date | null;
}

type Field = "text" | "number" | "boolean" | "date";

const SCHEMA_ID = "constant_list";
const INSTANCE = "one";
const EPOCH = new Date(0);
const LATER = new Date(1_700_000_000_123);
const BEFORE_CHRIST = new Date(-70_000_000_000_000);
const NULL_ROW = "null";
const MISSING_ROW = "missing";

const VALUES: Record<Field, Scalar[]> = {
  text: ["", "a", "A", 'quo"te', "back\\slash", "NULL", "{a,b}"],
  number: [0, 0.1, 5e-324, Number.MAX_SAFE_INTEGER, 1e21],
  boolean: [true, false],
  date: [EPOCH, LATER, BEFORE_CHRIST],
};
const FIELDS: Field[] = ["text", "number", "boolean", "date"];

const schema = new Schema<{ rows: Row }>(SCHEMA_ID, {
  rows: {
    fields: {
      text: "string",
      number: "number",
      boolean: "boolean",
      date: "date",
    },
    indexes: {},
  },
});

function Rows() {
  return schema.instance(INSTANCE).table("rows");
}

async function Answers(list: (Scalar | null)[], field: Field) {
  const answers = await Rows()
    .map((row) => ({
      id: row.key("_id"),
      found: ValueProxy.constant(list).includes(row.key(field)),
    }))
    .run();
  return new Map(answers.map(({ id, found }) => [id, found]));
}

async function FoundIn(list: Scalar[], field: Field): Promise<Scalar[]> {
  const answers = await Answers(list, field);
  return VALUES[field].filter((_, index) => answers.get(`${field}-${index}`));
}

/** Gives the text column a collation that ignores case, as a column of an external database can have. */
async function IgnoreCase(): Promise<void> {
  const held = await AcquireConnection();
  try {
    await held.apply(
      sql`CREATE COLLATION ignores_case (provider = icu, locale = 'und-u-ks-level2', deterministic = false)`,
    );
    await held.apply(
      sql`ALTER TABLE ${StoredTable(SCHEMA_ID, "rows")} ALTER COLUMN text TYPE text COLLATE ignores_case`,
    );
  } finally {
    held.release();
  }
}

describe("a constant list that includes a column", () => {
  before(async () => {
    await schema.createInstance(INSTANCE).run();
    const rows = FIELDS.flatMap((field) =>
      VALUES[field].map((value, index) => ({
        _id: `${field}-${index}`,
        [field]: value,
      })),
    );
    await Rows()
      .insert([
        ...rows,
        { _id: NULL_ROW, text: null, number: null, boolean: null, date: null },
        { _id: MISSING_ROW },
      ])
      .run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  it("finds exactly the values of the list, for each type", async () => {
    expect(
      await FoundIn(
        ["a", 'quo"te', "back\\slash", "NULL", "{a,b}", "b"],
        "text",
      ),
    ).to.deep.equal(["a", 'quo"te', "back\\slash", "NULL", "{a,b}"]);
    expect(await FoundIn([-0, 5e-324, 2], "number")).to.deep.equal([0, 5e-324]);
    expect(
      await FoundIn([Number.MAX_SAFE_INTEGER, 1e21], "number"),
    ).to.deep.equal([Number.MAX_SAFE_INTEGER, 1e21]);
    expect(await FoundIn([false], "boolean")).to.deep.equal([false]);
    expect(
      await FoundIn([LATER, BEFORE_CHRIST, new Date(1)], "date"),
    ).to.deep.equal([LATER, BEFORE_CHRIST]);
  });

  it("finds nothing in an empty list, nor a value of another type", async () => {
    for (const field of FIELDS) {
      expect(await FoundIn([], field), field).to.deep.equal([]);
    }
    expect(await FoundIn(["a", 0.1, EPOCH], "number")).to.deep.equal([0.1]);
    expect(await FoundIn([0, 1], "boolean")).to.deep.equal([]);
    expect(await FoundIn(["0.1"], "number")).to.deep.equal([]);
  });

  it("answers false, not null, for a null or missing value, and true where the list holds a null", async () => {
    for (const field of FIELDS) {
      const typed = await Answers(VALUES[field].slice(0, 1), field);
      const withNull = await Answers([VALUES[field][0], null], field);
      for (const id of [NULL_ROW, MISSING_ROW]) {
        expect(typed.get(id), `${field} ${id}`).to.equal(false);
        expect(withNull.get(id), `${field} ${id}`).to.equal(true);
      }
    }
  });

  it("tells two cases apart in a column whose collation ignores case", async () => {
    await IgnoreCase();
    expect(await FoundIn(["a", "b"], "text")).to.deep.equal(["a"]);
  });
});
