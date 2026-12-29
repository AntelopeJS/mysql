import { expect } from "chai";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { WaitForSchemaReady } from "../../implementations/database/schema";
import { NativeCount, RegisterSales, type SalesRow } from "../sales";
import { sql } from "../../statement";
import { RunAsOwner } from "./owner";

const SALES = "sales";

interface TypeCase {
  readonly native: string;
  /** What the client's owner writes. */
  readonly written: string;
  readonly declared: "string" | "number" | "boolean" | "date";
  readonly read: string | number | boolean | Date;
}

/** One column of each type a table of SQL Server may have, by its name in the test's table. */
const CASES: ReadonlyMap<string, TypeCase> = new Map(
  Object.entries<TypeCase>({
    fixed: {
      native: "char(5)",
      written: "'ab'",
      declared: "string",
      read: "ab",
    },
    narrow: {
      native: "varchar(20) COLLATE Latin1_General_CI_AS",
      written: "'\u00e9t\u00e9'",
      declared: "string",
      read: "\u00e9t\u00e9",
    },
    wide: {
      native: "nvarchar(max)",
      written: "N'\u65e5\u672c'",
      declared: "string",
      read: "\u65e5\u672c",
    },
    legacy: {
      native: "ntext",
      written: "N'old'",
      declared: "string",
      read: "old",
    },
    guid: {
      native: "uniqueidentifier",
      written: "'0e984725-c51c-4bf4-9960-e1c80e27aba0'",
      declared: "string",
      read: "0e984725-c51c-4bf4-9960-e1c80e27aba0",
    },
    clock: {
      native: "time(3)",
      written: "'10:20:30.123'",
      declared: "string",
      read: "10:20:30.123",
    },
    markup: {
      native: "xml",
      written: "'<a>1</a>'",
      declared: "string",
      read: "<a>1</a>",
    },
    tiny: { native: "tinyint", written: "255", declared: "number", read: 255 },
    small: {
      native: "smallint",
      written: "-32768",
      declared: "number",
      read: -32_768,
    },
    whole: {
      native: "int",
      written: "2147483647",
      declared: "number",
      read: 2_147_483_647,
    },
    large: {
      native: "bigint",
      written: "9007199254740993",
      declared: "string",
      read: "9007199254740993",
    },
    price: {
      native: "money",
      written: "1.2345",
      declared: "number",
      read: 1.2345,
    },
    exact_price: {
      native: "money",
      written: "-922337203685477.5808",
      declared: "string",
      read: "-922337203685477.5808",
    },
    turnover: {
      native: "decimal(12,2)",
      written: "1234567890.12",
      declared: "number",
      read: 1_234_567_890.12,
    },
    share: {
      native: "decimal(38,20)",
      written: "0.1",
      declared: "number",
      read: 0.1,
    },
    digits: {
      native: "decimal(20,17)",
      written: "-1.7976931348623157",
      declared: "number",
      read: -1.797_693_134_862_315_7,
    },
    exact: {
      native: "decimal(38,10)",
      written: "1234567890123456789012345678.0123456789",
      declared: "string",
      read: "1234567890123456789012345678.0123456789",
    },
    ratio: {
      native: "real",
      written: "0.1",
      declared: "number",
      read: Math.fround(0.1),
    },
    precise: {
      native: "float",
      written: "0.1e0",
      declared: "number",
      read: 0.1,
    },
    flag: { native: "bit", written: "1", declared: "boolean", read: true },
    day: {
      native: "date",
      written: "'0001-01-01'",
      declared: "date",
      read: new Date("0001-01-01T00:00:00.000Z"),
    },
    tick: {
      native: "datetime",
      written: "'2026-01-01T10:00:00.003'",
      declared: "date",
      read: new Date("2026-01-01T10:00:00.003Z"),
    },
    minute: {
      native: "smalldatetime",
      written: "'2026-01-01T10:20:00'",
      declared: "date",
      read: new Date("2026-01-01T10:20:00.000Z"),
    },
    fine: {
      native: "datetime2(7)",
      written: "'2026-01-01T10:00:00.1239999'",
      declared: "date",
      read: new Date("2026-01-01T10:00:00.123Z"),
    },
    offset_at: {
      native: "datetimeoffset(7)",
      written: "'2026-01-01T10:00:00.1239999+02:00'",
      declared: "date",
      read: new Date("2026-01-01T08:00:00.123Z"),
    },
  }),
);

const NAMES = [...CASES.keys()];

function CaseOf(name: string): TypeCase {
  const found = CASES.get(name);
  if (!found) {
    throw new Error(`no case is named ${name}`);
  }
  return found;
}

const DEFINITION: SchemaDefinition = {
  t_types: {
    fields: {
      _id: "string",
      id: "number",
      ...Object.fromEntries(NAMES.map((name) => [name, CaseOf(name).declared])),
    },
    indexes: {},
  },
};

const COLUMNS = NAMES.map((name) => `${name} ${CaseOf(name).native}`);
const VALUES = NAMES.map((name) => CaseOf(name).written);

/** The columns that hold a finer moment than a read answers, which is then not the one they hold. */
const FINER_THAN_READ = new Set(["fine", "offset_at"]);

describe("the types of SQL Server", function () {
  this.timeout(60_000);
  let schema: Schema<{ t_types: SalesRow }>;
  const rows = () => schema.instance().table("t_types");

  before(async () => {
    await RunAsOwner(
      "DROP TABLE IF EXISTS sales.t_types",
      `CREATE TABLE sales.t_types (id int IDENTITY PRIMARY KEY, stamp rowversion, ${COLUMNS.join(", ")})`,
      `INSERT INTO sales.t_types (${NAMES.join(", ")}) VALUES (${VALUES.join(", ")})`,
      "INSERT INTO sales.t_types DEFAULT VALUES",
      "GRANT INSERT, UPDATE, DELETE ON sales.t_types TO dms_client",
    );
    schema = new Schema<{ t_types: SalesRow }>(SALES, DEFINITION);
    await WaitForSchemaReady(SALES);
  });

  after(async () => {
    await RunAsOwner("DROP TABLE IF EXISTS sales.t_types");
    await RegisterSales();
  });

  it("read as the values their fields declare", async () => {
    const row = await rows().get("1").run();
    for (const name of NAMES) {
      expect(row?.[name], name).to.deep.equal(CaseOf(name).read);
    }
  });

  async function expectFoundUnlessFiner(
    filtered: (name: string) => ReturnType<ReturnType<typeof rows>["filter"]>,
  ): Promise<void> {
    for (const name of NAMES) {
      const found = await filtered(name).run();
      const expected = FINER_THAN_READ.has(name) ? [] : ["1"];
      expect(
        found.map(({ _id }) => _id),
        name,
      ).to.deep.equal(expected);
    }
  }

  it("match a filter for the value they read as, and a row with no value matches none", async () => {
    await expectFoundUnlessFiner((name) =>
      rows().filter((row) => row.key(name).eq(CaseOf(name).read)),
    );
  });

  it("match a filter for the value another query of the statement reads", async () => {
    await expectFoundUnlessFiner((name) =>
      rows().filter((row) =>
        row.key(name).eq(rows().pluck("_id", name).nth(0).key(name)),
      ),
    );
  });

  it("order against the value they read as", async () => {
    for (const name of NAMES.filter(
      (each) => CaseOf(each).declared !== "boolean",
    )) {
      const from = await rows()
        .filter((row) => row.key(name).ge(CaseOf(name).read))
        .run();
      expect(
        from.map(({ _id }) => _id),
        name,
      ).to.deep.equal(["1"]);
    }
  });

  it("are all below a number no decimal reaches, and above the same one below 0", async () => {
    for (const name of ["price", "turnover", "share", "digits"]) {
      const within = await rows()
        .filter((row) => row.key(name).lt(1e40).and(row.key(name).gt(-1e40)))
        .run();
      expect(
        within.map(({ _id }) => _id),
        name,
      ).to.deep.equal(["1"]);
    }
  });

  it("take back what was read of them, which a second read answers again", async () => {
    const row = await rows().get("1").run();
    const { _id, id, ...copy } = row ?? {};
    expect([_id, id]).to.deep.equal(["1", 1]);
    const [inserted] = await rows().insert(copy).run();
    const again = await rows().get(inserted).run();
    expect({ ...again, _id, id }).to.deep.equal(row);
    expect(await NativeCount(sql`SELECT COUNT(*) FROM sales.t_types`)).to.equal(
      3,
    );
  });
});
